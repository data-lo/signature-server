import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';

import { RedisService } from '../common/redis/redis.service';
import { UserEntity } from '../user/entities/user.entity';
import { AuthService } from './auth.service';
import { ACCESS_TOKEN_TTL_SECONDS } from './constants/session.constants';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import type { JwtPayload } from './interfaces/jwt-payload.interface';

const SECRET = 'secreto-de-prueba';
const LOGIN_AT = new Date('2026-12-04T12:00:00.000Z');

const user = {
  id: 'user-1',
  email: 'ana@empresa.com',
  roles: ['signer'],
  nationalId: 'GOMA900101MDFRNN01',
} as unknown as UserEntity;

function contextWith(token: string): ExecutionContext {
  const request = { headers: { authorization: `Bearer ${token}` } };
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/**
 * Vigencia de la sesión de punta a punta, con `JwtService` y `JwtAuthGuard` reales: el token que
 * emite el login dura 4 horas, sirve para rutas protegidas mientras sigue vigente, deja de servir
 * al vencer, y el logout lo invalida sin esperar a que venza.
 */
describe('vigencia de la sesión', () => {
  let jwtService: JwtService;
  let authService: AuthService;
  let guard: JwtAuthGuard;
  let blacklist: Set<string>;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(LOGIN_AT);
    blacklist = new Set();
    const redis = {
      set: jest.fn(async (key: string) => void blacklist.add(key)),
      get: jest.fn().mockResolvedValue(null),
      exists: jest.fn(async (key: string) => (blacklist.has(key) ? 1 : 0)),
    } as unknown as RedisService;

    // Misma configuración que `AuthModule`.
    jwtService = new JwtService({
      secret: SECRET,
      signOptions: { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
    });
    authService = new AuthService(jwtService, redis);
    guard = new JwtAuthGuard(
      {
        getAllAndOverride: jest.fn().mockReturnValue(false),
      } as unknown as Reflector,
      jwtService,
      redis,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('la vigencia configurada es de cuatro horas', () => {
    expect(ACCESS_TOKEN_TTL_SECONDS).toBe(14_400);
  });

  it('el token del login vence cuatro horas después de emitirse', () => {
    const token = authService.signJwtForUser(user);
    const { iat, exp } = jwtService.decode<JwtPayload>(token);

    expect(iat).toBe(LOGIN_AT.getTime() / 1000);
    expect(exp! - iat!).toBe(4 * 60 * 60);
  });

  it('da acceso a rutas protegidas mientras el token sigue vigente', async () => {
    const token = authService.signJwtForUser(user);

    jest.setSystemTime(LOGIN_AT.getTime() + (4 * 60 * 60 - 1) * 1000);

    await expect(guard.canActivate(contextWith(token))).resolves.toBe(true);
  });

  it('rechaza el token al cumplirse las cuatro horas (el frontend redirige al login con el 401)', async () => {
    const token = authService.signJwtForUser(user);

    jest.setSystemTime(LOGIN_AT.getTime() + 4 * 60 * 60 * 1000);

    await expect(guard.canActivate(contextWith(token))).rejects.toThrow(
      new UnauthorizedException('Token inválido o expirado'),
    );
  });

  it('cerrar sesión invalida el token sin esperar a que venza', async () => {
    const token = authService.signJwtForUser(user);

    await authService.blacklistJwt(jwtService.decode<JwtPayload>(token));

    await expect(guard.canActivate(contextWith(token))).rejects.toThrow(
      new UnauthorizedException('La sesión ha sido cerrada'),
    );
  });
});
