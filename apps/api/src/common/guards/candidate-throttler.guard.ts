import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import * as jwt from 'jsonwebtoken';

/**
 * Tracks rate limits per authenticated candidate (or staff user) rather than
 * shared lab IP so 100 candidates behind one NAT IP never throttle each other.
 */
@Injectable()
export class CandidateThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    if (req.candidate?.candidateId) {
      return `cand:${req.candidate.candidateId}`;
    }
    if (req.user?.sub) {
      return `staff:${req.user.sub}`;
    }

    const authHeader = req.headers?.authorization as string | undefined;
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      try {
        const secret = process.env.CANDIDATE_SESSION_SECRET;
        if (secret) {
          const payload = jwt.verify(token, secret) as {
            candidateId?: string;
            type?: string;
          };
          if (payload?.type === 'candidate' && payload.candidateId) {
            return `cand:${payload.candidateId}`;
          }
        }
      } catch {
        // Fallback to IP below if token is not a candidate token
      }
    }

    return req.ip ?? 'unknown';
  }
}
