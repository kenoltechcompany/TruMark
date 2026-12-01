import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FaceRecognitionService } from '../face-recognition/face-recognition.service';
import { deleteLocalFiles } from '../utils/file-cleanup.util';
import { readFileSync, existsSync } from 'fs';

@Injectable()
export class CourseRepService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly faceRecognition: FaceRecognitionService,
  ) {}

  private async getRepStudent(repId: string) {
    const student = await this.prisma.student.findFirst({
      where: { id: repId, isCourseRep: true },
      select: { id: true, classId: true, fullName: true },
    });
    if (!student || !student.classId) {
      throw new NotFoundException('You have not been assigned to a valid class.');
    }
    return student;
  }

  /**
   * Returns the class managed by this CourseRep, including registration link status
   * and the list of all enrolled students.
   */
  async getMyClass(repId: string) {
    const rep = await this.getRepStudent(repId);

    return this.prisma.class.findUnique({
      where: { id: rep.classId },
      include: {
        students: {
          select: {
            id: true,
            fullName: true,
            indexNumber: true,
            azurePersonId: true,
            isCourseRep: true,
            username: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }

  async getMyClasses(repId: string) {
    const rep = await this.getRepStudent(repId);
    return this.prisma.class.findMany({
      where: {
        OR: [{ id: rep.classId }, { createdByRepId: rep.id }],
      },
      select: {
        id: true,
        name: true,
        registrationLinkActive: true,
        createdAt: true,
        _count: { select: { students: true, sessions: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createClass(repId: string, name: string) {
    const rep = await this.getRepStudent(repId);
    const trimmed = name.trim();
    if (!trimmed) {
      throw new BadRequestException('Class name cannot be empty.');
    }
    // Preserve ownership of the rep's current class so they can always switch back
    await this.prisma.class.updateMany({
      where: { id: rep.classId, createdByRepId: null },
      data: { createdByRepId: rep.id },
    });
    const created = await this.prisma.class.create({
      data: {
        name: trimmed,
        createdByRepId: rep.id,
      },
    });
    await this.prisma.student.update({
      where: { id: rep.id },
      data: { classId: created.id },
    });
    return created;
  }

  async switchClass(repId: string, classId: string) {
    const rep = await this.getRepStudent(repId);
    const target = await this.prisma.class.findFirst({
      where: {
        id: classId,
        OR: [{ id: rep.classId }, { createdByRepId: rep.id }],
      },
      select: { id: true, name: true },
    });
    if (!target) {
      throw new NotFoundException('Class not found or not managed by you.');
    }
    await this.prisma.student.update({
      where: { id: rep.id },
      data: { classId: target.id },
    });
    return target;
  }

  /**
   * Toggles the registrationLinkActive flag for the CourseRep's class.
   */
  async toggleRegistration(repId: string) {
    const rep = await this.getRepStudent(repId);

    const cls = await this.prisma.class.findUnique({
      where: { id: rep.classId },
      select: { registrationLinkActive: true },
    });
    if (!cls) throw new NotFoundException('Class not found.');

    return this.prisma.class.update({
      where: { id: rep.classId },
      data: { registrationLinkActive: !cls.registrationLinkActive },
      select: { id: true, name: true, registrationLinkActive: true },
    });
  }

  /**
   * Creates a student enrolled in the CourseRep's class with reference photos.
   */
  async createStudent(
    repId: string,
    data: { fullName: string; indexNumber: string },
    imagePaths: string[],
  ) {
    const rep = await this.getRepStudent(repId);

    const existing = await this.prisma.student.findUnique({
      where: { indexNumber: data.indexNumber },
    });
    if (existing) {
      throw new BadRequestException('A student with this index number already exists.');
    }

    // Extract facial embedding (InsightFace) or enroll face_token (Face++)
    let faceEmbedding: number[] = [];
    let azurePersonId: string | null = null;
    const persistedImagePaths = [...imagePaths];
    try {
      const buffers = imagePaths
        .filter((p) => existsSync(p))
        .map((p) => readFileSync(p));
      if (buffers.length > 0) {
        persistedImagePaths.push(`data:image/jpeg;base64,${buffers[0].toString('base64')}`);
        if (this.faceRecognition.providerName === 'insightface') {
          faceEmbedding = await this.faceRecognition.extractEmbedding(buffers);
        } else if (this.faceRecognition.providerName === 'facepp') {
          azurePersonId = await this.faceRecognition.enrollStudentFace(rep.classId, buffers);
          faceEmbedding = await this.faceRecognition.extractEmbedding(buffers);
        }
      }
    } catch (err) {
      // Fallback: created without biometrics, will sync later
    }

    return this.prisma.student.create({
      data: {
        fullName: data.fullName,
        indexNumber: data.indexNumber,
        classId: rep.classId,
        imagePaths: persistedImagePaths,
        faceEmbedding,
        azurePersonId,
      },
      select: {
        id: true,
        fullName: true,
        indexNumber: true,
        imagePaths: true,
        isCourseRep: true,
        createdAt: true,
      },
    });
  }

  async getStudent(repId: string, studentId: string) {
    const rep = await this.getRepStudent(repId);

    const student = await this.prisma.student.findFirst({
      where: { id: studentId, classId: rep.classId },
    });
    if (!student) throw new NotFoundException('Student not found in your class.');
    return student;
  }

  async updateStudent(
    repId: string,
    studentId: string,
    data: { fullName?: string; indexNumber?: string },
  ) {
    await this.getStudent(repId, studentId);

    if (data.indexNumber) {
      const existing = await this.prisma.student.findFirst({
        where: { indexNumber: data.indexNumber, NOT: { id: studentId } },
      });
      if (existing) {
        throw new BadRequestException('A student with this index number already exists.');
      }
    }

    return this.prisma.student.update({
      where: { id: studentId },
      data,
      select: {
        id: true,
        fullName: true,
        indexNumber: true,
        isCourseRep: true,
        createdAt: true,
      },
    });
  }

  async deleteStudent(repId: string, studentId: string) {
    const student = await this.getStudent(repId, studentId);

    // Clean up local reference images
    deleteLocalFiles(student.imagePaths);

    return this.prisma.student.delete({ where: { id: studentId } });
  }

  async deleteStudents(repId: string, studentIds: string[]) {
    const rep = await this.getRepStudent(repId);

    const students = await this.prisma.student.findMany({
      where: { id: { in: studentIds }, classId: rep.classId },
      select: { id: true, imagePaths: true },
    });

    for (const s of students) {
      deleteLocalFiles(s.imagePaths);
    }

    const validIds = students.map((s) => s.id);
    if (validIds.length === 0) return { deleted: 0 };

    const result = await this.prisma.student.deleteMany({
      where: { id: { in: validIds } },
    });

    return { deleted: result.count };
  }

  /**
   * Bulk imports students from CSV into the CourseRep's class.
   */
  async importStudentsCsv(repId: string, csvContent: string) {
    const rep = await this.getRepStudent(repId);

    const lines = csvContent.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      throw new BadRequestException('CSV file is empty.');
    }

    const firstLine = lines[0].toLowerCase();
    const startIndex = firstLine.includes('name') || firstLine.includes('index') ? 1 : 0;

    let createdCount = 0;
    const errors: string[] = [];

    for (let i = startIndex; i < lines.length; i++) {
      const parts = lines[i].split(',').map((p) => p.trim().replace(/^["']|["']$/g, ''));
      if (parts.length < 2) continue;

      const [fullName, indexNumber] = parts;
      if (!fullName || !indexNumber) continue;

      try {
        const existing = await this.prisma.student.findUnique({ where: { indexNumber } });
        if (existing) {
          errors.push(`Row ${i + 1}: Index ${indexNumber} already exists.`);
          continue;
        }

        await this.prisma.student.create({
          data: {
            fullName,
            indexNumber,
            classId: rep.classId,
            imagePaths: [],
          },
        });
        createdCount++;
      } catch (err: any) {
        errors.push(`Row ${i + 1}: ${err.message}`);
      }
    }

    return {
      imported: createdCount,
      errors,
    };
  }

  /**
   * Creates a new session for the CourseRep's class with double-booking prevention.
   */
  private validateMeetingUrl(rawUrl?: string): string | null {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return null;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('Meeting link must be a valid https:// URL.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('Meeting link must start with https:// or http://.');
    }
    return parsed.toString();
  }

  private sanitizeCsvCell(value: unknown): string {
    const str = String(value ?? '');
    const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${neutralized.replace(/"/g, '""')}"`;
  }

  private generateSixDigitCode(): string {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  async createSession(
    repId: string,
    data: {
      name: string;
      startTime: string;
      endTime: string;
      mode?: 'IN_PERSON' | 'ONLINE';
      classroomId?: string;
      meetingUrl?: string;
      attendanceCode?: string;
    },
  ) {
    const rep = await this.getRepStudent(repId);
    const mode = data.mode === 'ONLINE' ? 'ONLINE' : 'IN_PERSON';

    const start = new Date(data.startTime);
    const end = new Date(data.endTime);
    if (start >= end) {
      throw new BadRequestException('startTime must be before endTime.');
    }

    if (mode === 'IN_PERSON') {
      if (!data.classroomId) {
        throw new BadRequestException('A classroom/venue is required for in-person sessions.');
      }
      const overlapping = await this.prisma.session.findFirst({
        where: {
          classroomId: data.classroomId,
          startTime: { lt: end },
          endTime: { gt: start },
        },
        include: { classroom: true, class: true },
      });

      if (overlapping) {
        throw new ConflictException(
          `Classroom "${overlapping.classroom?.name || 'Selected Venue'}" is already reserved for "${overlapping.name}" (${overlapping.class.name}) during this timeframe.`,
        );
      }
    }

    const attendanceCode =
      mode === 'ONLINE'
        ? (data.attendanceCode?.trim() || this.generateSixDigitCode())
        : null;

    return this.prisma.session.create({
      data: {
        name: data.name,
        mode,
        meetingUrl: mode === 'ONLINE' ? this.validateMeetingUrl(data.meetingUrl) : null,
        attendanceCode,
        startTime: start,
        endTime: end,
        classId: rep.classId,
        classroomId: mode === 'ONLINE' ? null : (data.classroomId || null),
      },
      include: { classroom: true },
    });
  }

  async getSessions(repId: string) {
    const rep = await this.getRepStudent(repId);

    return this.prisma.session.findMany({
      where: { classId: rep.classId },
      include: { classroom: true },
      orderBy: { startTime: 'desc' },
    });
  }

  async getSession(repId: string, sessionId: string) {
    const rep = await this.getRepStudent(repId);

    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, classId: rep.classId },
      include: { classroom: true },
    });
    if (!session) throw new NotFoundException('Session not found.');
    return session;
  }

  async updateSession(
    repId: string,
    sessionId: string,
    data: {
      name?: string;
      startTime?: string;
      endTime?: string;
      mode?: 'IN_PERSON' | 'ONLINE';
      classroomId?: string;
      meetingUrl?: string;
    },
  ) {
    const existing = await this.getSession(repId, sessionId);
    const targetMode = data.mode || (existing.mode as 'IN_PERSON' | 'ONLINE') || 'IN_PERSON';
    const targetClassroomId = targetMode === 'ONLINE' ? null : (data.classroomId || existing.classroomId);
    const start = data.startTime ? new Date(data.startTime) : existing.startTime;
    const end = data.endTime ? new Date(data.endTime) : existing.endTime;

    if (start >= end) {
      throw new BadRequestException('startTime must be before endTime.');
    }

    if (targetMode === 'IN_PERSON' && targetClassroomId) {
      const overlapping = await this.prisma.session.findFirst({
        where: {
          id: { not: sessionId },
          classroomId: targetClassroomId,
          startTime: { lt: end },
          endTime: { gt: start },
        },
        include: { classroom: true },
      });

      if (overlapping) {
        throw new ConflictException(
          `Classroom "${overlapping.classroom?.name || 'Selected Venue'}" is already reserved for another session during this timeframe.`,
        );
      }
    }

    const updateData: any = { mode: targetMode };
    if (data.name) updateData.name = data.name;
    if (targetMode === 'ONLINE') {
      updateData.classroomId = null;
      if (data.meetingUrl !== undefined) updateData.meetingUrl = this.validateMeetingUrl(data.meetingUrl);
      if (!existing.attendanceCode) updateData.attendanceCode = this.generateSixDigitCode();
    } else {
      if (data.classroomId) updateData.classroomId = data.classroomId;
      updateData.meetingUrl = null;
      updateData.attendanceCode = null;
    }
    if (data.startTime) updateData.startTime = start;
    if (data.endTime) updateData.endTime = end;

    return this.prisma.session.update({
      where: { id: sessionId },
      data: updateData,
      include: { classroom: true },
    });
  }

  async rotateAttendanceCode(repId: string, sessionId: string) {
    const existing = await this.getSession(repId, sessionId);
    if (existing.mode !== 'ONLINE') {
      throw new BadRequestException('Live Attendance PIN is only available for online sessions.');
    }
    const newCode = this.generateSixDigitCode();
    return this.prisma.session.update({
      where: { id: sessionId },
      data: { attendanceCode: newCode },
      select: { id: true, attendanceCode: true },
    });
  }

  async deleteSession(repId: string, sessionId: string) {
    await this.getSession(repId, sessionId);
    // Attendance records cascade-delete automatically
    return this.prisma.session.delete({ where: { id: sessionId } });
  }

  async deleteSessions(repId: string, sessionIds: string[]) {
    const rep = await this.getRepStudent(repId);

    const sessions = await this.prisma.session.findMany({
      where: { id: { in: sessionIds }, classId: rep.classId },
      select: { id: true },
    });
    const validIds = sessions.map((s) => s.id);
    if (validIds.length === 0) return { deleted: 0 };

    const result = await this.prisma.session.deleteMany({
      where: { id: { in: validIds } },
    });

    return { deleted: result.count };
  }

  async toggleSessionLock(repId: string, sessionId: string) {
    const session = await this.getSession(repId, sessionId);
    return this.prisma.session.update({
      where: { id: sessionId },
      data: { isLocked: !session.isLocked },
      include: { classroom: true },
    });
  }

  /**
   * Manually marks a student as attended for a session.
   * Useful when a student's phone died, had a camera failure, or has an excused presence.
   */
  async manualAttendance(repId: string, sessionId: string, studentId: string) {
    const session = await this.getSession(repId, sessionId);

    const student = await this.prisma.student.findFirst({
      where: { id: studentId, classId: session.classId },
    });
    if (!student) {
      throw new NotFoundException('Student is not enrolled in this session’s class.');
    }

    const existing = await this.prisma.attendanceRecord.findUnique({
      where: { studentId_sessionId: { studentId, sessionId } },
    });
    if (existing) {
      throw new BadRequestException('This student is already marked as attended.');
    }

    return this.prisma.attendanceRecord.create({
      data: {
        studentId,
        sessionId,
        confidence: 1.0, // 100% confidence for authorized manual check-in
      },
      include: {
        student: { select: { id: true, fullName: true, indexNumber: true } },
      },
    });
  }

  /**
   * Syncs this CourseRep's class with the active Face Recognition provider.
   */
  async syncToAzure(repId: string) {
    const rep = await this.getRepStudent(repId);
    const isInsightFace = this.faceRecognition.providerName === 'insightface';

    const cls = await this.prisma.class.findUnique({
      where: { id: rep.classId },
      include: {
        students: {
          select: { id: true, fullName: true, imagePaths: true, azurePersonId: true, faceEmbedding: true },
        },
      },
    });
    if (!cls) throw new NotFoundException('Class not found.');

    const unsyncedStudents = cls.students.filter((s) => {
      if (isInsightFace) {
        return !s.faceEmbedding || s.faceEmbedding.length === 0;
      }
      return !s.azurePersonId;
    });

    if (!unsyncedStudents.length) {
      return {
        synced: 0,
        message: isInsightFace
          ? 'All students are already synced with facial embeddings.'
          : 'All students are already synced to Azure.',
      };
    }

    const updated = await this.faceRecognition.syncClass(
      cls.id,
      cls.name,
      unsyncedStudents,
    );

    for (const student of updated) {
      const dataToUpdate: any = {};
      if (student.faceEmbedding && student.faceEmbedding.length > 0) {
        dataToUpdate.faceEmbedding = student.faceEmbedding;
      }
      if (student.azurePersonId) {
        dataToUpdate.azurePersonId = student.azurePersonId;
      }

      if (Object.keys(dataToUpdate).length > 0) {
        await this.prisma.student.update({
          where: { id: student.id },
          data: dataToUpdate,
        });
      }
    }

    return { synced: updated.length };
  }

  async getAttendance(repId: string, sessionId: string) {
    await this.getSession(repId, sessionId);
    return this.prisma.attendanceRecord.findMany({
      where: { sessionId },
      include: {
        student: {
          select: { id: true, fullName: true, indexNumber: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async deleteAttendanceRecord(
    repId: string,
    sessionId: string,
    attendanceId: string,
  ) {
    await this.getSession(repId, sessionId);

    const record = await this.prisma.attendanceRecord.findFirst({
      where: { id: attendanceId, sessionId },
    });
    if (!record) {
      throw new NotFoundException('Attendance record not found.');
    }

    return this.prisma.attendanceRecord.delete({ where: { id: attendanceId } });
  }

  async exportSessionCsv(repId: string, sessionId: string): Promise<string> {
    const session = await this.getSession(repId, sessionId);

    const allStudents = await this.prisma.student.findMany({
      where: { classId: session.classId },
      orderBy: { fullName: 'asc' },
    });

    const attendedRecords = await this.prisma.attendanceRecord.findMany({
      where: { sessionId },
      select: { studentId: true, createdAt: true, confidence: true },
    });

    const attendanceMap = new Map(
      attendedRecords.map((r) => [r.studentId, r]),
    );

    const rows = [
      ['Full Name', 'Index Number', 'Status', 'Time Checked In', 'Confidence'],
    ];

    for (const student of allStudents) {
      const record = attendanceMap.get(student.id);
      if (record) {
        rows.push([
          this.sanitizeCsvCell(student.fullName),
          this.sanitizeCsvCell(student.indexNumber),
          'Present',
          this.sanitizeCsvCell(record.createdAt.toISOString()),
          `${Math.round(record.confidence * 100)}%`,
        ]);
      } else {
        rows.push([
          this.sanitizeCsvCell(student.fullName),
          this.sanitizeCsvCell(student.indexNumber),
          'Absent',
          '-',
          '-',
        ]);
      }
    }

    return rows.map((r) => r.join(',')).join('\n');
  }
  async getVerificationSettings() {
    let settings = await this.prisma.systemSetting.findUnique({
      where: { id: 'default' },
    });
    if (!settings) {
      settings = await this.prisma.systemSetting.create({
        data: {
          id: 'default',
          enableLandingPage: true,
          enableBiometricValidation: true,
          enableGeofencing: true,
        },
      });
    }
    return {
      enableBiometricValidation: settings.enableBiometricValidation,
      enableGeofencing: settings.enableGeofencing,
      updatedAt: settings.updatedAt,
    };
  }

  async updateVerificationSettings(data: {
    enableBiometricValidation?: boolean;
    enableGeofencing?: boolean;
  }) {
    await this.getVerificationSettings();
    const updated = await this.prisma.systemSetting.update({
      where: { id: 'default' },
      data: {
        ...(data.enableBiometricValidation !== undefined
          ? { enableBiometricValidation: data.enableBiometricValidation }
          : {}),
        ...(data.enableGeofencing !== undefined
          ? { enableGeofencing: data.enableGeofencing }
          : {}),
      },
    });
    return {
      enableBiometricValidation: updated.enableBiometricValidation,
      enableGeofencing: updated.enableGeofencing,
      updatedAt: updated.updatedAt,
    };
  }
}