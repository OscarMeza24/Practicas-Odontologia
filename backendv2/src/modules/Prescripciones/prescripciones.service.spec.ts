import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrescripcionesService } from './prescripciones.service';
import { RoleEnum } from '../../common/enums/roles.enum';

const student = { id: 11, role: { nombre: RoleEnum.ESTUDIANTE } };

describe('PrescripcionesService access control', () => {
  it('denies access to prescriptions for another student case', async () => {
    const prisma = {
      casoClinico: {
        findUnique: jest.fn().mockResolvedValue({
          id: 7,
          estudianteId: 12,
          profesorId: 21,
          estado: 'EN_TRATAMIENTO',
        }),
      },
    };
    const service = new PrescripcionesService(prisma as any);

    await expect(service.listByCaso(7, student)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows access to prescriptions for the owner student case', async () => {
    const prisma = {
      casoClinico: {
        findUnique: jest.fn().mockResolvedValue({
          id: 7,
          estudianteId: student.id,
          profesorId: 21,
          estado: 'EN_TRATAMIENTO',
        }),
      },
      prescripcion: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new PrescripcionesService(prisma as any);

    await expect(service.listByCaso(7, student)).resolves.toEqual([]);
  });

  it('allows the owner student to read prescriptions from a finalized case', async () => {
    const records = [{ id: 1, casoClinicoId: 7 }];
    const prisma = {
      casoClinico: {
        findUnique: jest.fn().mockResolvedValue({
          id: 7,
          estudianteId: student.id,
          profesorId: 21,
          estado: 'FINALIZADO',
        }),
      },
      prescripcion: { findMany: jest.fn().mockResolvedValue(records) },
    };
    const service = new PrescripcionesService(prisma as any);

    await expect(service.listByCaso(7, student)).resolves.toEqual(records);
    expect(prisma.prescripcion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { casoClinicoId: 7 } }),
    );
  });

  it.each(['CANCELADO', 'RECHAZADO', 'FINALIZADO'])(
    'blocks creating prescriptions in a %s case',
    async (estado) => {
      const prisma = {
        prescripcion: { create: jest.fn() },
        casoClinico: {
          update: jest.fn(),
          findUnique: jest.fn().mockResolvedValue({
            id: 7,
            estudianteId: student.id,
            profesorId: 21,
            estado,
          }),
        },
      };
      const service = new PrescripcionesService(prisma as any);

      await expect(
        service.createForCaso(7, student, {
          medicamento: 'Ibuprofeno',
          dosis: '400 mg',
          frecuencia: 'cada 8 horas',
          duracion: '3 días',
          concentracion: '400',
          Nrodefarmacos: 1,
          presentacion: 'Tableta',
          viadeadministracion: 'Oral',
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.prescripcion.create).not.toHaveBeenCalled();
      expect(prisma.casoClinico.update).not.toHaveBeenCalled();
    },
  );
});
