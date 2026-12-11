import { Inject, Injectable, BadRequestException } from '@nestjs/common';
import { v2 as CloudinaryType, UploadApiResponse } from 'cloudinary';
import * as streamifier from 'streamifier';
import * as crypto from 'crypto';
import { CLOUDINARY } from './cloudinary/cloudinary.provider';
import { signCloudinaryAssetUrl } from '../../common/helpers/cloudinary-url';

export const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_RESUME_MIME = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

@Injectable()
export class StorageService {
  constructor(@Inject(CLOUDINARY) private cloudinary: typeof CloudinaryType) {}

  async uploadFile(file: Express.Multer.File): Promise<UploadApiResponse & { resumeHash: string }> {
    if (!ALLOWED_RESUME_MIME.includes(file.mimetype)) {
      throw new BadRequestException('Only PDF, DOC, and DOCX resume files are allowed');
    }
    if (file.size > MAX_RESUME_BYTES) {
      throw new BadRequestException('Resume file size exceeds 5 MB limit');
    }

    const resumeHash = crypto.createHash('sha256').update(file.buffer).digest('hex');

    return new Promise((resolve, reject) => {
      const uploadStream = this.cloudinary.uploader.upload_stream(
        {
          folder: 'hiresync-uploads',
          resource_type: 'raw',
          type: 'authenticated',
        },
        (error, result) => {
          if (error) return reject(new Error(error.message || JSON.stringify(error)));
          resolve({ ...(result as UploadApiResponse), resumeHash });
        },
      );
      streamifier.createReadStream(file.buffer).pipe(uploadStream);
    });
  }

  getSignedDownloadUrl(rawUrl: string, expiresInSeconds = 300): string {
    return signCloudinaryAssetUrl(this.cloudinary, rawUrl, expiresInSeconds);
  }

  generateSignedParams(orgId: string, candidateEmail: string) {
    const timestamp = Math.round(Date.now() / 1000);
    const folder = `resumes/${orgId}/${candidateEmail.replace(/[^a-zA-Z0-9]/g, '_')}/${timestamp}`;

    const signature = this.cloudinary.utils.api_sign_request(
      { timestamp, folder, type: 'authenticated' },
      process.env.CLOUDINARY_API_SECRET as string,
    );

    return {
      timestamp,
      folder,
      type: 'authenticated',
      signature,
      apiKey: process.env.CLOUDINARY_API_KEY,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    };
  }
}
