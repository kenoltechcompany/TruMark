import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  UseInterceptors,
  UploadedFiles,
  UploadedFile,
  BadRequestException,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { AdminOrCourseRepRoleGuard } from '../guards/admin-or-course-rep-role.guard';
import { PublicRegistrationService } from './public-registration.service';
import { IsString, MinLength, IsNumber, IsOptional } from 'class-validator';
import { Type } from 'class-transformer';

export class RegisterStudentDto {
  @IsString()
  @MinLength(1)
  fullName: string;

  @IsString()
  @MinLength(1)
  indexNumber: string;
}

export class CheckInDto {
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  latitude?: number;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  longitude?: number;

  @IsOptional()
  @IsString()
  indexNumber?: string;

  @IsOptional()
  @IsString()
  attendanceCode?: string;
}

const imageFileFilter = (
  _req: any,
  file: Express.Multer.File,
  callback: (error: Error | null, acceptFile: boolean) => void,
) => {
  if (!file.mimetype.match(/^image\/(jpeg|png|webp|jpg)$/i)) {
    return callback(
      new BadRequestException('Only image files (jpeg, png, webp) are allowed.'),
      false,
    );
  }
  callback(null, true);
};

@Controller('public')
export class PublicRegistrationController {
  constructor(private readonly service: PublicRegistrationService) {}

  @Get('settings')
  getPublicSettings() {
    return this.service.getPublicSettings();
  }

  @Get('classes/:id/registration-status')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  checkStatus(@Param('id') id: string) {
    return this.service.checkRegistrationStatus(id);
  }

  @Get('classes/:id/enrollment-status')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  checkEnrollmentStatus(
    @Param('id') id: string,
    @Query('indexNumber') indexNumber?: string,
  ) {
    return this.service.checkStudentEnrollmentStatus(id, indexNumber || '');
  }

  @Get('students/:indexNumber/attendance')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  getStudentAttendance(@Param('indexNumber') indexNumber: string) {
    return this.service.getStudentAttendanceHistory(indexNumber);
  }

  @Post('classes/:id/register-student')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(
    FilesInterceptor('images', 3, {
      fileFilter: imageFileFilter,
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB per photo
    }),
  )
  registerStudent(
    @Param('id') id: string,
    @Body() dto: RegisterStudentDto,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    if (!files || files.length !== 3) {
      throw new BadRequestException('Exactly 3 reference images are required for registration.');
    }
    const paths = files.map((f) => f.path);
    return this.service.registerStudent(id, dto, paths);
  }

  @Get('sessions/:id')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  getSession(@Param('id') id: string) {
    return this.service.getSession(id);
  }

  @Post('sessions/:id/check-in')
  @Throttle({ default: { limit: 15, ttl: 60000 } }) // 15 attempts per minute max per IP
  @UseInterceptors(
    FileInterceptor('image', {
      storage: memoryStorage(),
      fileFilter: imageFileFilter,
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
    }),
  )
  async checkIn(
    @Param('id') id: string,
    @Body() dto: CheckInDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.service.checkIn(id, {
      latitude: dto.latitude,
      longitude: dto.longitude,
      imageBuffer: file?.buffer,
      indexNumber: dto.indexNumber,
      attendanceCode: dto.attendanceCode,
    });
  }

  @Post('face-test/detect')
  @UseGuards(AuthGuard('jwt'), AdminOrCourseRepRoleGuard)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor('image', {
      storage: memoryStorage(),
      fileFilter: imageFileFilter,
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  async testDetect(@UploadedFile() file?: Express.Multer.File) {
    return this.service.testDetectFace(file?.buffer);
  }

  @Post('face-test/compare')
  @UseGuards(AuthGuard('jwt'), AdminOrCourseRepRoleGuard)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor('image', {
      storage: memoryStorage(),
      fileFilter: imageFileFilter,
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  async testCompare(
    @Body('faceToken1') faceToken1?: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.service.testCompareFace(faceToken1, file?.buffer);
  }
}
