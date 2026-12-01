import { UsuariosController } from './usuarios.controller';
import { UsuariosService } from './usuarios.service';

describe('UsuariosController statistics', () => {
  it('returns the statistics calculated by UsuariosService', async () => {
    const stats = {
      totalUsuarios: 1,
      usuariosActivos: 1,
      usuariosInactivos: 0,
      usuariosPorRol: [{ roleName: 'Profesor', count: 1 }],
    };
    const service = { getStats: jest.fn().mockResolvedValue(stats) };
    const controller = new UsuariosController(service as unknown as UsuariosService);

    await expect(controller.getStats()).resolves.toEqual(stats);
    expect(service.getStats).toHaveBeenCalledTimes(1);
  });
});
