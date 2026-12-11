import {
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
  Body,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { MAX_RESUME_BYTES, ALLOWED_RESUME_MIME, StorageService } from './storage.service';
import { memoryStorage } from 'multer';
import { IsString } from 'class-validator';
import { ApiConsumes, ApiBody, ApiTags, ApiOperation } from '@nestjs/swagger';

class SignUploadDto {
  @IsString()
  orgId!: string;

  @IsString()
  candidateEmail!: string;
}

@ApiTags('storage')
@Controller('storage')
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  @Post('sign-resume-upload')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Generate signed Cloudinary upload params (rate-limited)' })
  signResumeUpload(@Body() dto: SignUploadDto) {
    return this.storageService.generateSignedParams(dto.orgId, dto.candidateEmail);
  }

  @Post('upload')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_RESUME_BYTES },
      fileFilter: (_req, file, cb) => {
        if (!ALLOWED_RESUME_MIME.includes(file.mimetype)) {
          return cb(
            new BadRequestException('Only PDF, DOC, and DOCX resume files are allowed'),
            false,
          );
        }
        cb(null, true);
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload candidate resume (PDF/DOC/DOCX, max 5 MB, rate-limited)' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  async uploadFile(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No file provided');
    }
    const result = await this.storageService.uploadFile(file);
    return {
      url: result.secure_url,
      publicId: result.public_id,
      resourceType: result.resource_type,
      format: result.format,
      bytes: result.bytes,
      resumeHash: result.resumeHash,
    };
  }
}
