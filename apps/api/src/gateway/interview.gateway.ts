import {
  WebSocketGateway, WebSocketServer, SubscribeMessage, MessageBody,
  ConnectedSocket, OnGatewayConnection, OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import { canAccessCandidateChannel, canAccessInterviewerChannel } from 'src/common/helpers/interview-access';
import { resolveDisplayName } from 'src/common/helpers/resolve-display-name';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { buildCopilotPrompt } from 'src/modules/questions/prompts/interview-copilot.prompt';
import { generateWithFallback } from 'src/common/helpers/gemini-fallback';


const prisma = new PrismaClient();
const geminiClient = new GoogleGenerativeAI(process.env.GEMINI_API_KEY as string);
const COPILOT_MODEL = process.env.GEMINI_MODEL_PRIMARY as string;

interface SocketUser {
  id: string;
  type: 'staff' | 'candidate';
  role?: string;
  orgId: string;
  roomId?: string;
}

@WebSocketGateway({ cors: { origin: '*' } })
export class InterviewGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private logger = new Logger(InterviewGateway.name);
  private activeQuestionTimers = new Map<
    string,
    {
      questionId: string;
      question: unknown;
      startedAt: Date;
      endsAt: Date;
      timeoutRef: NodeJS.Timeout;
    }
  >();

  handleConnection(socket: Socket) {
    const token = socket.handshake.auth?.token as string;
    if (!token) return socket.disconnect();

    try {
      try {
        const payload: any = jwt.verify(token, process.env.JWT_ACCESS_SECRET as string);
        socket.data.user = { id: payload.sub, type: 'staff', role: payload.role, orgId: payload.orgId } as SocketUser;
      } catch {
        const payload: any = jwt.verify(token, process.env.CANDIDATE_SESSION_SECRET as string);
        socket.data.user = { id: payload.candidateId, type: 'candidate', orgId: payload.orgId } as SocketUser;
      }
    } catch {
      this.logger.warn('Socket auth failed');
      socket.disconnect();
    }
  }

  handleDisconnect(socket: Socket) {
    const user = socket.data.user as SocketUser;
    if (user?.roomId) this.server.to(user.roomId).emit('presence:left', { userId: user.id });
  }

  private async loadInterview(interviewId: string, orgId: string) {
    if (!orgId || !interviewId) return null;
    return prisma.interview.findFirst({ where: { id: interviewId, orgId } });
  }

  // ---- Main room (video/code collaboration) — unchanged from before ----
  @SubscribeMessage('room:join')
  async handleJoinRoom(@ConnectedSocket() socket: Socket, @MessageBody() data: { roomId: string; interviewId: string }) {
    const user = socket.data.user as SocketUser;
    if (!user?.orgId) return socket.emit('error', { message: 'Unauthorized' });
    const interview = await this.loadInterview(data.interviewId, user.orgId);
    if (!interview || interview.roomId !== data.roomId) return socket.emit('error', { message: 'Invalid room' });

    const authorized = canAccessCandidateChannel(user, interview);
    if (!authorized) return socket.emit('error', { message: 'Not authorized for this room' });

    user.roomId = data.roomId;
    socket.join(data.roomId);

    // Record join in InterviewRoom.participants for attendance tracking
    const room = await prisma.interviewRoom.findUnique({
      where: { interviewId: interview.id },
      select: { participants: true },
    });
    if (!room) {
      await prisma.interviewRoom.create({
        data: { interviewId: interview.id, participants: [user.id] },
      });
    } else if (!room.participants.includes(user.id)) {
      await prisma.interviewRoom.update({
        where: { interviewId: interview.id },
        data: { participants: { push: user.id } },
      });
    }

    this.server.to(data.roomId).emit('presence:joined', { userId: user.id, type: user.type });
  }

 @SubscribeMessage('code:snapshot')
async handleCodeSnapshot(@ConnectedSocket() socket: Socket, @MessageBody() data: { language: string; code: string }) {
  const user = socket.data.user as SocketUser;
  if (!user?.roomId) return;

  const last = await prisma.codeSnapshot.findFirst({ where: { roomId: user.roomId }, orderBy: { revision: 'desc' } });
  const snapshot = await prisma.codeSnapshot.create({
    data: { roomId: user.roomId, userId: user.id, language: data.language, code: data.code, revision: (last?.revision ?? 0) + 1 },
  });

  const displayName = await resolveDisplayName(user.id, user.type);
  socket.to(user.roomId).emit('code:updated', { ...snapshot, editorName: displayName });
}

@SubscribeMessage('cursor:move')
async handleCursorMove(@ConnectedSocket() socket: Socket, @MessageBody() data: { line: number; column: number }) {
  const user = socket.data.user as SocketUser;
  if (!user?.roomId) return;
  const displayName = await resolveDisplayName(user.id, user.type);
  socket.to(user.roomId).emit('cursor:update', { userId: user.id, name: displayName, ...data });
}

  // ---- NEW: Chat channels (candidate / interviewer) ----
  @SubscribeMessage('chat:join')
  async handleChatJoin(@ConnectedSocket() socket: Socket, @MessageBody() data: { interviewId: string; channel: 'candidate' | 'interviewer' }) {
    const user = socket.data.user as SocketUser;
    if (!user?.orgId) return socket.emit('error', { message: 'Unauthorized' });
    const interview = await this.loadInterview(data.interviewId, user.orgId);
    if (!interview) return socket.emit('error', { message: 'Interview not found' });

    const allowed = data.channel === 'candidate'
      ? canAccessCandidateChannel(user, interview)
      : canAccessInterviewerChannel(user, interview);

    if (!allowed) return socket.emit('error', { message: 'Not authorized for this channel' });

    const room = `interview:${data.interviewId}:${data.channel === 'candidate' ? 'candidate' : 'interviewers'}`;
    socket.join(room);
    socket.data.chatRoom = room;
    socket.data.chatChannel = data.channel === 'candidate' ? 'CANDIDATE' : 'INTERVIEWER';
    socket.data.interviewId = data.interviewId;
  }

  @SubscribeMessage('chat:send')
  async handleChatSend(@ConnectedSocket() socket: Socket, @MessageBody() data: { message: string }) {
    const user = socket.data.user as SocketUser;
    const room = socket.data.chatRoom as string;
    if (!room || !data.message?.trim()) return;

    const saved = await prisma.chatMessage.create({
      data: {
        roomId: socket.data.interviewId,
        channel: socket.data.chatChannel,
        senderId: user.id,
        senderType: user.type,
        message: data.message.trim(),
      },
    });
    this.server.to(room).emit('chat:message', saved);
  }

  @SubscribeMessage('chat:typing')
  handleTyping(@ConnectedSocket() socket: Socket) {
    const user = socket.data.user as SocketUser;
    const room = socket.data.chatRoom as string;
    if (room) socket.to(room).emit('chat:typing', { userId: user.id });
  }

  @SubscribeMessage('chat:stop-typing')
  handleStopTyping(@ConnectedSocket() socket: Socket) {
    const user = socket.data.user as SocketUser;
    const room = socket.data.chatRoom as string;
    if (room) socket.to(room).emit('chat:stop-typing', { userId: user.id });
  }

  @SubscribeMessage('chat:read')
  handleRead(@ConnectedSocket() socket: Socket) {
    const user = socket.data.user as SocketUser;
    const room = socket.data.chatRoom as string;
    if (room) socket.to(room).emit('chat:read', { userId: user.id, at: new Date() });
  }

  @SubscribeMessage('copilot:ask')
async handleCopilotAsk(
  @ConnectedSocket() socket: Socket,
  @MessageBody() data: { interviewId: string; candidateId: string; question: string },
) {
  const user = socket.data.user as SocketUser;
  if (!user?.orgId) return socket.emit('error', { message: 'Unauthorized' });

  const interview = await this.loadInterview(data.interviewId, user.orgId);
  if (!interview) {
    return socket.emit('error', { message: 'Interview not found' });
  }

  const allowed = canAccessInterviewerChannel(user, interview);
  if (!allowed) {
    return socket.emit('error', { message: 'Copilot is only available to interviewers' });
  }
  if (!interview.candidateIds.includes(data.candidateId)) {
    return socket.emit('error', { message: 'Candidate is not part of this interview' });
  }

  const analysis = await prisma.aiResumeAnalysis.findFirst({
    where: { jobId: interview.jobId, candidateId: data.candidateId, orgId: interview.orgId },
    orderBy: { createdAt: 'desc' },
  });
  const job = await prisma.job.findFirst({ where: { id: interview.jobId, orgId: interview.orgId } });

  try {
  const prompt = buildCopilotPrompt(
    analysis?.fullAnalysis ?? {},
    { title: job?.title ?? '', skills: job?.skills ?? [] },
    interview.interviewType,
    data.question,
  );

  const answer = await generateWithFallback(geminiClient, [prompt]);

  socket.emit('copilot:response', { question: data.question, answer, at: new Date() });
} catch (err) {
  socket.emit('copilot:response', {
    question: data.question,
    answer: 'AI assistant is temporarily unavailable. Please try again.',
    at: new Date(),
    error: true,
  });
}
}

  // ---- Human Interview Question Timer ----
  @SubscribeMessage('question:assign')
  async handleAssignQuestion(
    @ConnectedSocket() socket: Socket,
    @MessageBody()
    data: {
      interviewId: string;
      questionId?: string;
      question: unknown;
      durationSeconds: number;
    },
  ) {
    const user = socket.data.user as SocketUser;
    if (!user) return;
    if (!Number.isFinite(data.durationSeconds) || data.durationSeconds <= 0) {
      return socket.emit('error', { message: 'durationSeconds must be positive' });
    }

    const interview = await this.loadInterview(data.interviewId, user.orgId);
    if (!interview) return socket.emit('error', { message: 'Interview not found' });

    if (!canAccessInterviewerChannel(user, interview)) {
      return socket.emit('error', { message: 'Only interviewers can assign timed questions' });
    }

    const prevTimer = this.activeQuestionTimers.get(interview.roomId);
    if (prevTimer) clearTimeout(prevTimer.timeoutRef);

    const questionId = data.questionId ?? `q-${Date.now()}`;
    const startedAt = new Date();
    const endsAt = new Date(startedAt.getTime() + data.durationSeconds * 1000);

    const timeoutRef = setTimeout(() => {
      this.activeQuestionTimers.delete(interview.roomId);
      this.server?.to(interview.roomId).emit('question:expired', {
        interviewId: interview.id,
        questionId,
        endedAt: new Date(),
      });
    }, data.durationSeconds * 1000);
    timeoutRef.unref?.();

    this.activeQuestionTimers.set(interview.roomId, {
      questionId,
      question: data.question,
      startedAt,
      endsAt,
      timeoutRef,
    });

    this.server?.to(interview.roomId).emit('question:assigned', {
      interviewId: interview.id,
      questionId,
      question: data.question,
      durationSeconds: data.durationSeconds,
      startedAt,
      endsAt,
      serverNow: startedAt,
    });
  }

  @SubscribeMessage('question:submit')
  async handleSubmitQuestionAnswer(
    @ConnectedSocket() socket: Socket,
    @MessageBody()
    data: {
      interviewId: string;
      questionId: string;
      answer?: string;
      code?: string;
      language?: string;
    },
  ) {
    const user = socket.data.user as SocketUser;
    if (!user || user.type !== 'candidate') return;

    const interview = await this.loadInterview(data.interviewId, user.orgId);
    if (!interview || !canAccessCandidateChannel(user, interview)) {
      return socket.emit('error', { message: 'Not authorized for this interview' });
    }

    const active = this.activeQuestionTimers.get(interview.roomId);
    if (!active || active.questionId !== data.questionId) {
      return socket.emit('error', { message: 'No active question or timer expired' });
    }
    if (Date.now() > active.endsAt.getTime() + 2000) {
      return socket.emit('error', { message: 'Question time is over' });
    }

    this.server?.to(interview.roomId).emit('question:submitted', {
      interviewId: interview.id,
      questionId: data.questionId,
      candidateId: user.id,
      answer: data.answer ?? null,
      code: data.code ?? null,
      language: data.language ?? null,
      submittedAt: new Date(),
    });
  }
}