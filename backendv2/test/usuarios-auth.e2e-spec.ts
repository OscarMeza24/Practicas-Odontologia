import { INestApplication, Injectable } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PassportModule, PassportStrategy } from '@nestjs/passport';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { ExtractJwt, Strategy } from 'passport-jwt';
import * as request from 'supertest';
import { UsuariosController } from '../src/modules/usuarios/usuarios.controller';
import { UsuariosService } from '../src/modules/usuarios/usuarios.service';
import { JwtAuthGuard } from '../src/guards/jwt-auth.guard';
import { RolesGuard } from '../src/guards/roles.guard';
import { RoleEnum } from '../src/common/enums/roles.enum';
import { PermisoEnum } from '../src/common/enums/permisos.enum';

const TEST_SECRET = 'usuarios-access-test-secret';

@Injectable()
class TestJwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: TEST_SECRET,
    });
  }

  validate(payload: { sub: number; role: string; permisos?: PermisoEnum[] }) {
    return {
      id: payload.sub,
      role: {
        nombre: payload.role,
        permisos: (payload.permisos ?? []).map((nombre) => ({ permiso: { nombre } })),
      },
    };
  }
}

describe('UsuariosController access (e2e, isolated)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  const stats = {
    totalUsuarios: 2,
    usuariosActivos: 1,
    usuariosInactivos: 1,
    usuariosPorRol: [{ roleName: RoleEnum.ADMIN, count: 2 }],
  };
  const service = {
    getStats: jest.fn().mockResolvedValue(stats),
    create: jest.fn().mockResolvedValue({ id: 5 }),
    findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    findOne: jest.fn().mockResolvedValue({ id: 5 }),
    update: jest.fn().mockResolvedValue({ id: 5 }),
    changePassword: jest.fn().mockResolvedValue({ message: 'ok' }),
    toggleActive: jest.fn().mockResolvedValue({ id: 5 }),
    remove: jest.fn().mockResolvedValue({ message: 'ok' }),
    generateImportTemplate: jest.fn().mockResolvedValue(Buffer.from('template')),
    importFromExcel: jest.fn().mockResolvedValue({ creados: 1, actualizados: 0, detalles: [] }),
    exportToExcel: jest.fn().mockResolvedValue(Buffer.from('export')),
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PassportModule, JwtModule.register({ secret: TEST_SECRET })],
      controllers: [UsuariosController],
      providers: [
        JwtAuthGuard,
        RolesGuard,
        TestJwtStrategy,
        { provide: UsuariosService, useValue: service },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    jwt = moduleFixture.get(JwtService);
    await app.init();
  });

  afterAll(async () => app.close());

  const tokenFor = (role: RoleEnum) => jwt.sign({ sub: 10, role });

  it('returns 401 without a token', async () => {
    await request(app.getHttpServer()).get('/usuarios').expect(401);
  });

  it('requires a JWT, the administrator role and VER_USUARIOS for statistics', async () => {
    const path = '/usuarios/stats/overview';
    const permisos = [PermisoEnum.VER_USUARIOS];
    const professor = jwt.sign({ sub: 10, role: RoleEnum.PROFESOR, permisos });
    const admin = jwt.sign({ sub: 10, role: RoleEnum.ADMIN, permisos });

    await request(app.getHttpServer()).get(path).expect(401);
    await request(app.getHttpServer()).get(path)
      .set('Authorization', `Bearer ${tokenFor(RoleEnum.ADMIN)}`).expect(403);
    await request(app.getHttpServer()).get(path)
      .set('Authorization', `Bearer ${professor}`).expect(403);
    expect(service.getStats).not.toHaveBeenCalled();

    await request(app.getHttpServer()).get(path)
      .set('Authorization', `Bearer ${admin}`).expect(200, stats);
    expect(service.getStats).toHaveBeenCalledTimes(1);
  });

  it('allows an administrator to list, consult, create, edit, activate, deactivate, and delete users', async () => {
    const authorization = `Bearer ${tokenFor(RoleEnum.ADMIN)}`;
    await request(app.getHttpServer()).get('/usuarios').set('Authorization', authorization).expect(200);
    await request(app.getHttpServer()).get('/usuarios/5').set('Authorization', authorization).expect(200);
    await request(app.getHttpServer())
      .post('/usuarios')
      .set('Authorization', authorization)
      .send({ roleId: 1 })
      .expect(201);
    await request(app.getHttpServer())
      .patch('/usuarios/5')
      .set('Authorization', authorization)
      .send({ roleId: 2 })
      .expect(200);
    await request(app.getHttpServer())
      .patch('/usuarios/5/activate')
      .set('Authorization', authorization)
      .expect(200);
    await request(app.getHttpServer())
      .patch('/usuarios/5/deactivate')
      .set('Authorization', authorization)
      .expect(200);
    await request(app.getHttpServer())
      .delete('/usuarios/5')
      .set('Authorization', authorization)
      .expect(200);
  });

  it('allows a professor to consult the student list', async () => {
    await request(app.getHttpServer())
      .get('/usuarios')
      .set('Authorization', `Bearer ${tokenFor(RoleEnum.PROFESOR)}`)
      .expect(200);
  });

  it('allows a professor to register a student through the protected endpoint', async () => {
    await request(app.getHttpServer())
      .post('/usuarios')
      .set('Authorization', `Bearer ${tokenFor(RoleEnum.PROFESOR)}`)
      .send({ roleId: 3 })
      .expect(201);
  });

  it.each([RoleEnum.ESTUDIANTE, RoleEnum.SECRETARIO])(
    'returns 403 when %s tries to list users',
    async (role) => {
      await request(app.getHttpServer())
        .get('/usuarios')
        .set('Authorization', `Bearer ${tokenFor(role)}`)
        .expect(403);
    },
  );

  it('returns 403 when a professor tries to deactivate a user', async () => {
    await request(app.getHttpServer())
      .patch('/usuarios/5/deactivate')
      .set('Authorization', `Bearer ${tokenFor(RoleEnum.PROFESOR)}`)
      .expect(403);
  });
});
