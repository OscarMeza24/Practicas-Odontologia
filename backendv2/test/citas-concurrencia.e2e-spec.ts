import { randomUUID } from 'crypto';
import { EstadoCita, TipoDocumento } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RoleEnum } from '../src/common/enums/roles.enum';
import { CitasService } from '../src/modules/Citas/citas.service';

const url = process.env.CITAS_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;

function barreraDeDos() {
  let llegadas = 0;
  let liberar: () => void;
  const ambasLecturas = new Promise<void>((resolve) => { liberar = resolve; });
  return async () => {
    if (++llegadas === 2) liberar();
    let limite: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        ambasLecturas,
        new Promise<never>((_, reject) => {
          limite = setTimeout(() => reject(new Error('No se alcanzaron ambas lecturas')), 5000);
        }),
      ]);
    } finally {
      clearTimeout(limite);
    }
  };
}

describePostgres('Citas concurrentes en PostgreSQL aislado', () => {
  let primera: PrismaService;
  let segunda: PrismaService;
  let estudianteId: number;
  let otroEstudianteId: number;
  let docenteId: number;
  let pacienteId: number;
  let especialidadId: number;
  const actor = { id: 0, role: { nombre: RoleEnum.ADMIN } };

  beforeAll(async () => {
    const destino = new URL(url!);
    if (!/^\/h07_citas_test(?:_[a-z0-9_]+)?$/.test(destino.pathname)) {
      throw new Error('Use una base desechable llamada h07_citas_test o h07_citas_test_<sufijo>.');
    }
    destino.searchParams.set('connection_limit', '1');
    primera = new PrismaService({ datasourceUrl: destino.href });
    segunda = new PrismaService({ datasourceUrl: destino.href });
    const [sesionA, sesionB] = await Promise.all([
      primera.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`,
      segunda.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`,
    ]);
    expect(sesionA[0].pid).not.toBe(sesionB[0].pid);
    const restricciones = await primera.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE conrelid = '"Citas"'::regclass AND contype = 'x'
        AND conname IN ('citas_estudiante_intervalo_excl', 'citas_docente_intervalo_excl')
    `;
    expect(restricciones).toHaveLength(2);

    const sufijo = randomUUID();
    const nacimiento = new Date('1990-01-01T00:00:00Z');
    const parroquia = await primera.parroquia.create({
      data: {
        nombre: sufijo,
        canton: { create: {
          nombre: sufijo,
          provincia: { create: { nombre: sufijo, pais: { create: { nombre: sufijo } } } },
        } },
      },
    });
    const paciente = await primera.paciente.create({
      data: { nombre: 'Paciente', apellido: 'Prueba', fechaNacimiento: nacimiento, parroquiaId: parroquia.id },
    });
    pacienteId = paciente.id;
    especialidadId = (await primera.especialidad.create({ data: { nombre: sufijo } })).id;

    async function crearUsuario(nombreRol: RoleEnum) {
      const role = await primera.role.upsert({
        where: { nombre: nombreRol }, create: { nombre: nombreRol }, update: {},
      });
      const id = randomUUID();
      return primera.usuario.create({
        data: {
          roleId: role.id, nombre: 'Usuario', apellido: 'Prueba', email: `${id}@example.test`,
          fechaNacimiento: nacimiento, password: 'fixture', numeroDocumento: id,
          tipoDocumento: TipoDocumento.CEDULA,
        },
      });
    }
    estudianteId = (await crearUsuario(RoleEnum.ESTUDIANTE)).id;
    otroEstudianteId = (await crearUsuario(RoleEnum.ESTUDIANTE)).id;
    docenteId = (await crearUsuario(RoleEnum.PROFESOR)).id;
    actor.id = (await crearUsuario(RoleEnum.ADMIN)).id;
  });

  afterAll(async () => {
    await Promise.all([primera?.$disconnect(), segunda?.$disconnect()]);
  });

  function dto(fecha: string, estudiante = estudianteId, docente?: number) {
    return {
      fecha, estudianteId: estudiante, docenteId: docente, pacienteId, especialidadId,
      horainicio: '09:00', horafin: '10:00',
    };
  }

  function servicio(client: PrismaService, esperar: () => Promise<void>) {
    // La barrera solo coordina el orden. Ambas lecturas y escrituras usan PostgreSQL.
    return new CitasService({
      paciente: client.paciente, especialidad: client.especialidad, usuario: client.usuario,
      cita: {
        findUnique: (args) => client.cita.findUnique(args),
        findFirst: async (args) => {
          const resultado = await client.cita.findFirst(args);
          expect(resultado).toBeNull();
          await esperar();
          return resultado;
        },
        create: (args) => client.cita.create(args),
        update: (args) => client.cita.update(args),
      },
    } as PrismaService);
  }

  async function competir(
    fecha: string,
    izquierda: (s: CitasService) => Promise<unknown>,
    derecha: (s: CitasService) => Promise<unknown>,
  ) {
    const esperar = barreraDeDos();
    const resultados = await Promise.allSettled([
      izquierda(servicio(primera, esperar)), derecha(servicio(segunda, esperar)),
    ]);
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rechazo = resultados.find((r) => r.status === 'rejected');
    expect(rechazo).toMatchObject({ reason: { status: 409 } });
    const persistidas = await primera.cita.findMany({
      where: { fecha: new Date(`${fecha}T00:00:00Z`), pacienteId, estado: { not: EstadoCita.CANCELADA } },
    });
    expect(persistidas).toHaveLength(1);
    expect(persistidas[0].horainicio).toEqual(new Date(`${fecha}T09:00:00`));
    expect(persistidas[0].horafin).toEqual(new Date(`${fecha}T10:00:00`));
  }

  it('permite solo una alta concurrente para el mismo estudiante sin docente', async () => {
    const fecha = '2036-01-05';
    await competir(fecha, (s) => s.create(dto(fecha), actor), (s) => s.create(dto(fecha), actor));
  });

  it('permite solo una alta concurrente para el mismo docente con estudiantes distintos', async () => {
    const fecha = '2036-01-06';
    await competir(fecha,
      (s) => s.create(dto(fecha, estudianteId, docenteId), actor),
      (s) => s.create(dto(fecha, otroEstudianteId, docenteId), actor),
    );
  });

  it('protege un alta concurrente contra una reprogramación', async () => {
    const fecha = '2036-01-07';
    const previa = await new CitasService(primera).create(dto('2036-01-08'), actor);
    await competir(fecha, (s) => s.create(dto(fecha), actor),
      (s) => s.update(previa.id, { fecha }, actor),
    );
  });

  it('protege un alta concurrente contra una reactivación', async () => {
    const fecha = '2036-01-09';
    const servicioInicial = new CitasService(primera);
    const previa = await servicioInicial.create(dto(fecha), actor);
    await servicioInicial.cancelar(previa.id, actor);
    await competir(fecha, (s) => s.create(dto(fecha), actor),
      (s) => s.update(previa.id, { estado: EstadoCita.RESERVADA }, actor),
    );
  });

  it('permite intervalos contiguos y citas simultáneas de estudiantes distintos sin docente', async () => {
    const fecha = '2036-01-10';
    const s = new CitasService(primera);
    await s.create(dto(fecha), actor);
    await s.create({ ...dto(fecha), horainicio: '10:00', horafin: '11:00' }, actor);
    await s.create(dto(fecha, otroEstudianteId), actor);
    expect(await primera.cita.count({
      where: { pacienteId, fecha: new Date(`${fecha}T00:00:00Z`) },
    })).toBe(3);
  });
});
