import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { InterviewsService } from '../interviews/interviews.service';
import { MAX_RESUME_BYTES, StorageService } from './storage.service';
import { StorageController } from './storage.controller';
import { OtpController } from '../otp/otp.controller';
import { AuthController } from '../auth/auth.controller';
import { CandidateAuthController } from '../candidate-auth/candidate-auth.controller';
import { ApplicationsService } from '../applications/applications.service';
import { BillingService } from '../billing/billing.service';
import { parseCloudinaryUrl, signCloudinaryAssetUrl } from '../../common/helpers/cloudinary-url';

describe('Tier 1 Security & Hardening (B-069, B-075, B-088, B-101)', () => {
  beforeEach(() => {
    process.env.CANDIDATE_SESSION_SECRET = 'test-cand-secret';
    process.env.JWT_ACCESS_SECRET = 'test-staff-secret';
  });

  describe('B-069: Magic-link sessionToken generation', () => {
    it('issues valid candidate and staff Socket.IO sessionTokens', async () => {
      const mockPrisma: any = {
        user: { findFirst: jest.fn().mockResolvedValue({ role: 'interviewer' }) },
      };
      const service = new InterviewsService(mockPrisma, {} as any);

      const candToken = service.issueCandidateSessionToken('cand-1', 'org-a', 'int-1');
      const candPayload = jwt.verify(candToken, 'test-cand-secret') as any;
      expect(candPayload.candidateId).toBe('cand-1');
      expect(candPayload.orgId).toBe('org-a');
      expect(candPayload.interviewId).toBe('int-1');

      const staffToken = await service.issueStaffSessionToken('user-1', 'org-a', 'int-1');
      const staffPayload = jwt.verify(staffToken, 'test-staff-secret') as any;
      expect(staffPayload.sub).toBe('user-1');
      expect(staffPayload.role).toBe('interviewer');
      expect(staffPayload.orgId).toBe('org-a');
    });
  });

  describe('B-075: Hardened resume upload (PDF/DOC/DOCX, 5 MB cap)', () => {
    it('rejects non-document mime types and files over 5 MB', async () => {
      const mockCloudinary: any = {
        uploader: { upload_stream: jest.fn() },
        utils: { api_sign_request: jest.fn().mockReturnValue('sig') },
      };
      const storage = new StorageService(mockCloudinary);

      await expect(
        storage.uploadFile({
          mimetype: 'image/png',
          size: 1024,
          buffer: Buffer.from('x'),
        } as any),
      ).rejects.toThrow(BadRequestException);

      await expect(
        storage.uploadFile({
          mimetype: 'application/pdf',
          size: MAX_RESUME_BYTES + 1,
          buffer: Buffer.alloc(10),
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('B-088: Per-route rate limits metadata', () => {
    it('attaches @Throttle limits on OTP, Auth, CandidateAuth, and Storage routes', () => {
      const getLimit = (proto: any, method: string) =>
        Reflect.getMetadata('THROTTLER:LIMITdefault', proto[method]);

      expect(getLimit(OtpController.prototype, 'send')).toBe(3);
      expect(getLimit(OtpController.prototype, 'verify')).toBe(5);
      expect(getLimit(AuthController.prototype, 'register')).toBe(5);
      expect(getLimit(AuthController.prototype, 'login')).toBe(10);
      expect(getLimit(AuthController.prototype, 'refresh')).toBe(20);
      expect(getLimit(CandidateAuthController.prototype, 'request')).toBe(3);
      expect(getLimit(CandidateAuthController.prototype, 'verify')).toBe(5);
      expect(getLimit(StorageController.prototype, 'uploadFile')).toBe(5);
      expect(getLimit(StorageController.prototype, 'signResumeUpload')).toBe(5);
    });
  });

  describe('B-101: Private / signed Cloudinary URLs with orgId isolation', () => {
    it('parses and signs authenticated Cloudinary URLs while preserving legacy public URLs', () => {
      const authUrl = 'https://res.cloudinary.com/demo/raw/authenticated/s--ZqMvTOIN--/v1797019546/hiresync-uploads/cv.pdf';
      const parsed = parseCloudinaryUrl(authUrl);
      expect(parsed).toEqual({
        resourceType: 'raw',
        deliveryType: 'authenticated',
        publicId: 'hiresync-uploads/cv.pdf',
      });

      const mockClient: any = {
        utils: {
          private_download_url: jest.fn().mockReturnValue('https://signed.example/cv.pdf?sig=1'),
        },
      };
      const signed = signCloudinaryAssetUrl(mockClient, authUrl, 300);
      expect(signed).toBe('https://signed.example/cv.pdf?sig=1');
      expect(mockClient.utils.private_download_url).toHaveBeenCalledWith(
        'hiresync-uploads/cv.pdf',
        '',
        expect.objectContaining({ resource_type: 'raw', type: 'authenticated' }),
      );

      const legacyUrl = 'https://res.cloudinary.com/demo/raw/upload/v1700000/hiresync-uploads/old.pdf';
      expect(signCloudinaryAssetUrl(mockClient, legacyUrl, 300)).toBe(legacyUrl);
    });

    it('enforces orgId isolation when requesting resume or receipt signed URLs (404 on foreign org)', async () => {
      const mockPrisma: any = {
        application: { findFirst: jest.fn().mockResolvedValue(null) },
        payment: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const apps = new ApplicationsService(mockPrisma, {} as any, {} as any);
      await expect(apps.getResumeDownloadUrl('org-b', 'app-org-a')).rejects.toThrow(NotFoundException);

      const billing = new BillingService({} as any, {} as any, mockPrisma, {} as any);
      await expect(billing.getReceiptDownloadUrl('org-b', 'pay-org-a')).rejects.toThrow(NotFoundException);
    });
  });
});
