import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { EstadoCita } from '@prisma/client';
import { CitasService } from './citas.service';
import { RoleEnum } from '../../common/enums/roles.enum';

const student = { id: 11, role: { nombre: RoleEnum.ESTUDIANTE } };
const professor = { id: 21, role: { nombre: RoleEnum.PROFESOR } };

describe('CitasService update', () => {
  const diaOriginal = '2026-12-01';
  const diaNuevo = '2026-12-02';
  const fechaLocal = (dia: string, hora: string) => new Date(`${dia}T${hora}:00`);

  function setup(estado: EstadoCita = EstadoCita.RESERVADA) {
    const cita = {
      id: 5,
      estudianteId: student.id,
      docenteId: professor.id,
      estado,
      fecha: new Date(Date.UTC(2026, 11, 1)),
      horainicio: fechaLocal(diaOriginal, '09:00'),
      horafin: fechaLocal(diaOriginal, '10:00'),
    };
    const prisma = {
      cita: {
        findUnique: jest.fn().mockResolvedValue(cita),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({ id: cita.id }),
      },
    };
    return { cita, prisma, service: new CitasService(prisma as any) };
  }

  it.each([
    ['only the date', { fecha: diaNuevo }, diaNuevo, '09:00', '10:00'],
    ['only the start time', { horainicio: '09:15' }, diaOriginal, '09:15', '10:00'],
    ['only the end time', { horafin: '10:30' }, diaOriginal, '09:00', '10:30'],
    ['the date and start time', { fecha: diaNuevo, horainicio: '09:15' }, diaNuevo, '09:15', '10:00'],
    ['the date and end time', { fecha: diaNuevo, horafin: '10:30' }, diaNuevo, '09:00', '10:30'],
    ['the date and both times', { fecha: diaNuevo, horainicio: '11:00', horafin: '12:00' }, diaNuevo, '11:00', '12:00'],
  ] as const)('checks and saves the same interval when updating %s', async (_, dto, dia, inicio, fin) => {
    const { prisma, service } = setup();

    await service.update(5, dto, student);

    const horainicio = fechaLocal(dia, inicio);
    const horafin = fechaLocal(dia, fin);
    expect(prisma.cita.findFirst).toHaveBeenCalledWith({
      where: {
        id: { not: 5 },
        estado: { not: EstadoCita.CANCELADA },
        OR: [{ estudianteId: student.id }, { docenteId: professor.id }],
        AND: [{ horainicio: { lt: horafin } }, { horafin: { gt: horainicio } }],
      },
      select: { id: true },
    });
    expect(prisma.cita.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 5 },
      data: { ...('fecha' in dto ? { fecha: new Date(Date.UTC(2026, 11, 2)) } : {}), horainicio, horafin },
    }));
  });

  it('updates observations without checking availability or rewriting the interval', async () => {
    const { prisma, service } = setup();

    await service.update(5, { observaciones: 'Nota actualizada' }, student);

    expect(prisma.cita.findFirst).not.toHaveBeenCalled();
    expect(prisma.cita.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { observaciones: 'Nota actualizada' },
    }));
  });

  it.each([
    [{ horainicio: '10:00' }, 'La hora de fin debe ser posterior a la hora de inicio'],
    [{ horafin: 'hora inválida' }, 'Las horas de inicio y fin deben ser válidas'],
    [{ fecha: '2026-02-30' }, 'La fecha de la cita debe ser válida y tener formato YYYY-MM-DD'],
    [{ fecha: '2026-2-03' }, 'La fecha de la cita debe ser válida y tener formato YYYY-MM-DD'],
    [{ fecha: '2026-12-02T00:00:00Z' }, 'La fecha de la cita debe ser válida y tener formato YYYY-MM-DD'],
  ] as const)('rejects an invalid resulting interval without writing (%o)', async (dto, message) => {
    const { prisma, service } = setup();

    await expect(service.update(5, dto, student)).rejects.toMatchObject({ status: 400, message });
    expect(prisma.cita.findFirst).not.toHaveBeenCalled();
    expect(prisma.cita.update).not.toHaveBeenCalled();
  });

  it('returns 409 without writing when reactivation overlaps another appointment', async () => {
    const { prisma, service } = setup(EstadoCita.CANCELADA);
    prisma.cita.findFirst.mockResolvedValue({ id: 6 });

    await expect(service.update(5, { estado: EstadoCita.RESERVADA }, student))
      .rejects.toMatchObject({ status: 409 });
    expect(prisma.cita.update).not.toHaveBeenCalled();
  });

  it.each([
    EstadoCita.RESERVADA, EstadoCita.DISPONIBLE, EstadoCita.FINALIZADA, EstadoCita.NO_ASISTIO,
  ])('checks the stored interval excluding the edited appointment when reactivating to %s', async (estado) => {
    const { cita, prisma, service } = setup(EstadoCita.CANCELADA);

    await expect(service.update(cita.id, { estado }, student)).resolves.toEqual({ id: cita.id });
    expect(prisma.cita.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: { not: cita.id },
        AND: [{ horainicio: { lt: cita.horafin } }, { horafin: { gt: cita.horainicio } }],
      }),
    }));
    expect(prisma.cita.update).toHaveBeenCalledWith(expect.objectContaining({ data: { estado } }));
  });

  it('cancels an appointment without checking availability', async () => {
    const { prisma, service } = setup();

    await service.cancelar(5, student);

    expect(prisma.cita.findFirst).not.toHaveBeenCalled();
    expect(prisma.cita.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { estado: EstadoCita.CANCELADA },
    }));
  });
});

describe('CitasService access control', () => {
  it('denies a student access to another student appointment', async () => {
    const prisma = {
      cita: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5,
          estudianteId: 12,
          docenteId: professor.id,
        }),
      },
    };
    const service = new CitasService(prisma as any);

    await expect(service.findOne(5, student)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not allow a student to create an appointment for another student', async () => {
    const prisma = {
      paciente: { findUnique: jest.fn().mockResolvedValue({ id: 8, activo: true }) },
      especialidad: { findUnique: jest.fn().mockResolvedValue({ id: 3 }) },
      usuario: {
        findUnique: jest.fn().mockResolvedValue({
          id: 12,
          activo: true,
          role: { nombre: RoleEnum.ESTUDIANTE },
        }),
      },
    };
    const service = new CitasService(prisma as any);

    await expect(
      service.create(
        {
          fecha: '2026-12-01',
          horainicio: '09:00',
          horafin: '09:30',
          pacienteId: 8,
          especialidadId: 3,
          estudianteId: 12,
        } as any,
        student,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('scopes appointment lists to the authenticated student', async () => {
    const prisma = { cita: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new CitasService(prisma as any);

    await service.findAll(999, 999, student);

    expect(prisma.cita.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ estudianteId: student.id }) }),
    );
  });

  it('rejects an appointment whose end time is before its start time', async () => {
    const prisma = {
      paciente: { findUnique: jest.fn().mockResolvedValue({ id: 8, activo: true }) },
      especialidad: { findUnique: jest.fn().mockResolvedValue({ id: 3 }) },
      usuario: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(
          where.id === student.id
            ? { id: student.id, activo: true, role: { nombre: RoleEnum.ESTUDIANTE } }
            : { id: where.id, activo: true, role: { nombre: RoleEnum.PROFESOR } },
        )),
      },
      cita: { findFirst: jest.fn(), create: jest.fn() },
    };
    const service = new CitasService(prisma as any);

    await expect(
      service.create(
        {
          fecha: '2026-12-01',
          horainicio: '10:00',
          horafin: '09:30',
          pacienteId: 8,
          especialidadId: 3,
          estudianteId: student.id,
          docenteId: professor.id,
        } as any,
        student,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an overlapping appointment', async () => {
    const prisma = {
      paciente: { findUnique: jest.fn().mockResolvedValue({ id: 8, activo: true }) },
      especialidad: { findUnique: jest.fn().mockResolvedValue({ id: 3 }) },
      usuario: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(
          where.id === student.id
            ? { id: student.id, activo: true, role: { nombre: RoleEnum.ESTUDIANTE } }
            : { id: where.id, activo: true, role: { nombre: RoleEnum.PROFESOR } },
        )),
      },
      cita: {
        findFirst: jest.fn().mockResolvedValue({ id: 99 }),
        create: jest.fn(),
      },
    };
    const service = new CitasService(prisma as any);

    await expect(
      service.create(
        {
          fecha: '2026-12-01',
          horainicio: '09:00',
          horafin: '09:30',
          pacienteId: 8,
          especialidadId: 3,
          estudianteId: student.id,
          docenteId: professor.id,
        } as any,
        student,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
