import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { CreateCitaDto } from './dto/create-cita.dto';
import { UpdateCitaDto } from './dto/update-cita.dto';
import { EstadoCita, Prisma } from '@prisma/client';
import { RoleEnum } from '../../common/enums/roles.enum';

interface AuthenticatedUser {
  id: number;
  role: { nombre: RoleEnum };
}

const MENSAJE_SOLAPAMIENTO = 'Ya existe una cita que se solapa con el horario seleccionado';

@Injectable()
export class CitasService {
  constructor(private prisma: PrismaService) {}

  private combinarFechaYHora(fecha: string, hora: string): Date {
    return new Date(`${fecha}T${hora}:00`);
  }

  private trasladarHora(fecha: string, horaExistente: Date): Date {
    const resultado = this.combinarFechaYHora(fecha, '12:00');
    resultado.setHours(
      horaExistente.getHours(),
      horaExistente.getMinutes(),
      horaExistente.getSeconds(),
      horaExistente.getMilliseconds(),
    );
    return resultado;
  }

  async create(createCitaDto: CreateCitaDto, requester: AuthenticatedUser) {
    // Validar paciente
    const paciente = await this.prisma.paciente.findUnique({
      where: { id: createCitaDto.pacienteId },
      select: { id: true, activo: true },
    });
    if (!paciente) {
      throw new NotFoundException(`Paciente con ID ${createCitaDto.pacienteId} no encontrado`);
    }
    if (!paciente.activo) {
      throw new BadRequestException('El paciente seleccionado está inactivo');
    }

    // Validar especialidad
    const especialidad = await this.prisma.especialidad.findUnique({
      where: { id: createCitaDto.especialidadId },
    });
    if (!especialidad) {
      throw new NotFoundException(`Especialidad con ID ${createCitaDto.especialidadId} no encontrada`);
    }

    // Validar estudiante
    const estudiante = await this.prisma.usuario.findUnique({
      where: { id: createCitaDto.estudianteId },
      include: { role: true },
    });
    if (!estudiante) {
      throw new NotFoundException(`Estudiante con ID ${createCitaDto.estudianteId} no encontrado`);
    }
    if (estudiante.role.nombre !== RoleEnum.ESTUDIANTE) {
      throw new BadRequestException('La persona asignada no tiene rol de estudiante');
    }
    if (!estudiante.activo) {
      throw new BadRequestException('El estudiante seleccionado está inactivo');
    }

    if (requester.role.nombre === RoleEnum.ESTUDIANTE) {
      if (createCitaDto.estudianteId !== requester.id) {
        throw new ForbiddenException('No puede crear citas para otro estudiante');
      }
    }

    const effectiveDocenteId =
      requester.role.nombre === RoleEnum.PROFESOR
        ? requester.id
        : createCitaDto.docenteId;

    // Validar docente si se proporciona y el actor no sustituye automáticamente su asignación
    if (effectiveDocenteId) {
      const docente = await this.prisma.usuario.findUnique({
        where: { id: effectiveDocenteId },
        include: { role: true },
      });
      if (!docente) {
        throw new NotFoundException(`Docente con ID ${effectiveDocenteId} no encontrado`);
      }
      if (!docente.activo) {
        throw new BadRequestException('El docente seleccionado está inactivo');
      }
      if (docente.role.nombre !== RoleEnum.PROFESOR) {
        throw new BadRequestException('La persona asignada no tiene rol de profesor');
      }
    }

    // Validar que hora fin sea después de hora inicio
    if (createCitaDto.horainicio >= createCitaDto.horafin) {
      throw new BadRequestException('La hora de fin debe ser posterior a la hora de inicio');
    }

    const horaInicio = this.combinarFechaYHora(createCitaDto.fecha, createCitaDto.horainicio);
    const horaFin = this.combinarFechaYHora(createCitaDto.fecha, createCitaDto.horafin);
    await this.ensureSinChoque({
      estudianteId: createCitaDto.estudianteId,
      docenteId: effectiveDocenteId,
      horaInicio,
      horaFin,
    });

    // Crear la cita
    const cita = await this.guardarCita(() => this.prisma.cita.create({
      data: {
        fecha: new Date(createCitaDto.fecha),
        horainicio: horaInicio,
        horafin: horaFin,
        estado: EstadoCita.RESERVADA,
        observaciones: createCitaDto.observaciones,
        pacienteId: createCitaDto.pacienteId,
        especialidadId: createCitaDto.especialidadId,
        estudianteId: createCitaDto.estudianteId,
        docenteId: effectiveDocenteId,
      },
      include: {
        paciente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            numeroDocumento: true,
          },
        },
        especialidad: {
          select: {
            id: true,
            nombre: true,
          },
        },
        estudiante: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
        docente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
      },
    }));

    return cita;
  }

  async findAll(
    pacienteId?: number,
    estudianteId?: number,
    requester?: AuthenticatedUser,
  ) {
    const where: any = {};
    
    if (pacienteId) {
      where.pacienteId = pacienteId;
    }
    
    if (requester?.role.nombre === RoleEnum.ESTUDIANTE) {
      where.estudianteId = requester.id;
    } else if (estudianteId) {
      where.estudianteId = estudianteId;
    }
    if (requester?.role.nombre === RoleEnum.PROFESOR) {
      where.docenteId = requester.id;
    }

    const citas = await this.prisma.cita.findMany({
      where,
      include: {
        paciente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            numeroDocumento: true,
          },
        },
        especialidad: {
          select: {
            id: true,
            nombre: true,
          },
        },
        estudiante: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
        docente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
      },
      orderBy: [
        { fecha: 'desc' },
        { horainicio: 'desc' },
      ],
    });

    return citas;
  }

  async findOne(id: number, requester?: AuthenticatedUser) {
    const cita = await this.prisma.cita.findUnique({
      where: { id },
      include: {
        paciente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            numeroDocumento: true,
            telefono: true,
            email: true,
          },
        },
        especialidad: {
          select: {
            id: true,
            nombre: true,
          },
        },
        estudiante: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
          },
        },
        docente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            email: true,
          },
        },
      },
    });

    if (!cita) {
      throw new NotFoundException(`Cita con ID ${id} no encontrada`);
    }
    this.assertCanAccess(cita, requester);

    return cita;
  }

  async update(
    id: number,
    updateCitaDto: UpdateCitaDto,
    requester?: AuthenticatedUser,
  ) {
    // Verificar que existe
    const citaExistente = await this.findOne(id, requester);

    const cambiaFecha = updateCitaDto.fecha != null;
    const cambiaIntervalo = Boolean(
      cambiaFecha || updateCitaDto.horainicio || updateCitaDto.horafin,
    );
    const estadoFinal = updateCitaDto.estado ?? citaExistente.estado;
    const seReactiva = citaExistente.estado === EstadoCita.CANCELADA &&
      estadoFinal !== EstadoCita.CANCELADA;

    let intervalo = {
      horainicio: citaExistente.horainicio,
      horafin: citaExistente.horafin,
    };
    let fechaParaGuardar: Date | undefined;

    if (cambiaIntervalo) {
      let fechaBase: string;
      if (cambiaFecha) {
        fechaBase = updateCitaDto.fecha;
        const mensaje = 'La fecha de la cita debe ser válida y tener formato YYYY-MM-DD';
        if (fechaBase.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(fechaBase)) {
          throw new BadRequestException(mensaje);
        }
        const [anio, mes, dia] = fechaBase.split('-').map(Number);
        fechaParaGuardar = new Date(`${fechaBase}T00:00:00.000Z`);
        if (
          fechaParaGuardar.getUTCFullYear() !== anio ||
          fechaParaGuardar.getUTCMonth() + 1 !== mes ||
          fechaParaGuardar.getUTCDate() !== dia
        ) {
          throw new BadRequestException(mensaje);
        }
      } else {
        const fechaExistente = citaExistente.fecha;
        if (!Number.isFinite(fechaExistente.getTime())) {
          throw new BadRequestException('La fecha de la cita no es válida');
        }
        // La fecha almacenada representa el día de la cita en UTC.
        const anio = String(fechaExistente.getUTCFullYear()).padStart(4, '0');
        const mes = String(fechaExistente.getUTCMonth() + 1).padStart(2, '0');
        const dia = String(fechaExistente.getUTCDate()).padStart(2, '0');
        fechaBase = `${anio}-${mes}-${dia}`;
      }
      intervalo = {
        horainicio: updateCitaDto.horainicio
          ? this.combinarFechaYHora(fechaBase, updateCitaDto.horainicio)
          : this.trasladarHora(fechaBase, citaExistente.horainicio),
        horafin: updateCitaDto.horafin
          ? this.combinarFechaYHora(fechaBase, updateCitaDto.horafin)
          : this.trasladarHora(fechaBase, citaExistente.horafin),
      };
    }

    if (cambiaIntervalo || seReactiva) {
      const { horainicio, horafin } = intervalo;
      if (!Number.isFinite(horainicio.getTime()) || !Number.isFinite(horafin.getTime())) {
        throw new BadRequestException('Las horas de inicio y fin deben ser válidas');
      }
      if (horainicio >= horafin) {
        throw new BadRequestException('La hora de fin debe ser posterior a la hora de inicio');
      }
      await this.ensureSinChoque({
        estudianteId: citaExistente.estudianteId,
        docenteId: citaExistente.docenteId,
        horaInicio: horainicio,
        horaFin: horafin,
        excludeId: id,
      });
    }

    const citaActualizada = await this.guardarCita(() => this.prisma.cita.update({
      where: { id },
      data: {
        ...(fechaParaGuardar && { fecha: fechaParaGuardar }),
        ...(cambiaIntervalo && intervalo),
        ...(updateCitaDto.estado && { estado: updateCitaDto.estado }),
        ...(updateCitaDto.observaciones !== undefined && { observaciones: updateCitaDto.observaciones }),
      },
      include: {
        paciente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
            numeroDocumento: true,
          },
        },
        especialidad: {
          select: {
            id: true,
            nombre: true,
          },
        },
        estudiante: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
        docente: {
          select: {
            id: true,
            nombre: true,
            apellido: true,
          },
        },
      },
    }));

    return citaActualizada;
  }

  async cancelar(id: number, requester?: AuthenticatedUser) {
    return this.update(id, { estado: EstadoCita.CANCELADA }, requester);
  }

  private async guardarCita<T>(escribir: () => Promise<T>): Promise<T> {
    for (let intento = 0; ; intento++) {
      try {
        return await escribir();
      } catch (error) {
        if (error instanceof Prisma.PrismaClientUnknownRequestError) {
          // Prisma 6.8 expone SQLSTATE y el nombre de la restricción en el diagnóstico del motor.
          const diagnostico = error.message.match(
            /^ConnectorError\(ConnectorError \{ user_facing_error: None, kind: QueryError\(PostgresError \{ code: "([A-Z0-9]{5})", message: "((?:\\.|[^"\\])*)"/m,
          );
          const codigo = diagnostico?.[1];
          const mensaje = diagnostico?.[2];
          if (
            codigo === '23P01' &&
            /\\\"citas_(?:estudiante|docente)_intervalo_excl\\\"/.test(mensaje ?? '')
          ) {
            throw new ConflictException(MENSAJE_SOLAPAMIENTO);
          }
          // PostgreSQL abortó la escritura. Al repetirla, las restricciones siguen aplicándose.
          if (codigo === '40P01' && intento < 2) continue;
        }
        throw error;
      }
    }
  }

  private async ensureSinChoque({
    estudianteId,
    docenteId,
    horaInicio,
    horaFin,
    excludeId,
  }: {
    estudianteId: number;
    docenteId: number | null | undefined;
    horaInicio: Date;
    horaFin: Date;
    excludeId?: number;
  }) {
    const condiciones = [
      { estudianteId },
      ...(docenteId ? [{ docenteId }] : []),
    ];

    const choque = await this.prisma.cita.findFirst({
      where: {
        ...(excludeId ? { id: { not: excludeId } } : {}),
        estado: { not: EstadoCita.CANCELADA },
        OR: condiciones,
        AND: [
          { horainicio: { lt: horaFin } },
          { horafin: { gt: horaInicio } },
        ],
      },
      select: { id: true },
    });

    if (choque) {
      throw new ConflictException(MENSAJE_SOLAPAMIENTO);
    }
  }

  private assertCanAccess(
    cita: { estudianteId: number; docenteId: number | null },
    requester?: AuthenticatedUser,
  ) {
    if (!requester) return;
    if (requester.role.nombre === RoleEnum.ADMIN) return;
    if (
      requester.role.nombre === RoleEnum.PROFESOR &&
      cita.docenteId === requester.id
    ) return;
    if (
      requester.role.nombre === RoleEnum.ESTUDIANTE &&
      cita.estudianteId === requester.id
    ) return;
    throw new ForbiddenException('No tiene acceso a esta cita');
  }
}
