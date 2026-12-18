import { Router } from 'express';
import oracledb from 'oracledb';
import { createSession, deleteSession, publicSession } from '../auth/sessions';
import { hashPassword, verifyPassword } from '../auth/password';
import { withConnection, queryRows, DbRow } from '../db/query';
import { asyncHandler, HttpError } from '../http/errors';
import { requireAuth, sessionFrom } from '../middleware/requireAuth';

const DRIVER_SCREEN_CODE = '8820';
const ADMIN_MASTER_SCREEN_CODES = ['1101', '1102', '1103'];

function credentials(body: unknown): { username: string; password: string } {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Username and password are required');
  }
  const data = body as Record<string, unknown>;
  if (
    typeof data.username !== 'string' || !data.username.trim() ||
    typeof data.password !== 'string' || !data.password
  ) {
    throw new HttpError(400, 'Username and password are required');
  }
  return { username: data.username.trim(), password: data.password };
}

export function createAuthRouter(pool: oracledb.Pool): Router {
  const router = Router();

  router.post('/passenger/register', asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    const username = typeof data?.username === 'string' ? data.username.trim().toLowerCase() : '';
    const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
    const phone = typeof data?.phone === 'string' ? data.phone.trim() : '';
    const userType = typeof data?.user_type === 'string' ? data.user_type : '';
    const password = typeof data?.password === 'string' ? data.password : '';

    if (!name || !username || !email || !phone || !userType || !password) {
      throw new HttpError(400, 'กรุณากรอกข้อมูลให้ครบทุกช่อง');
    }
    if (name.length > 150 || username.length > 50 || email.length > 100 || phone.length > 20) {
      throw new HttpError(400, 'ข้อมูลบางช่องยาวเกินกำหนด');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, 'รูปแบบอีเมลไม่ถูกต้อง');
    }
    if (!/^[^\s@]+@mut\.ac\.th$/i.test(email) || username !== email) {
      throw new HttpError(400, 'กรุณาใช้อีเมล @mut.ac.th เป็นชื่อผู้ใช้และอีเมลสำหรับสมัครสมาชิก');
    }
    if (!['นักศึกษา', 'อาจารย์', 'บุคลากร'].includes(userType)) {
      throw new HttpError(400, 'ประเภทผู้ใช้งานไม่ถูกต้อง');
    }
    if (password.length < 8) {
      throw new HttpError(400, 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร');
    }

    const passwordHash = await hashPassword(password);
    try {
      const user = await withConnection(pool, async (connection) => {
        const result = await connection.execute<{ USER_ID: number }>(`
          INSERT INTO SYSTEM_USER (NAME, USERNAME, PASSWORD_HASH, USER_TYPE, PHONE, EMAIL)
          VALUES (:name, :username, :passwordHash, :userType, :phone, :email)
          RETURNING USER_ID INTO :userId
        `, {
          name,
          username,
          passwordHash,
          userType,
          phone,
          email,
          userId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        }, { autoCommit: true });
        const outBinds = result.outBinds as { userId: number[] };
        return { userId: Number(outBinds.userId[0]) };
      });
      response.status(201).json({ status: 'created', user_id: user.userId });
    } catch (error) {
      if ((error as { errorNum?: number }).errorNum === 1) {
        throw new HttpError(409, 'ชื่อผู้ใช้หรืออีเมลนี้ถูกลงทะเบียนแล้ว');
      }
      throw error;
    }
  }));

  router.post('/passenger/login', asyncHandler(async (request, response) => {
    const input = credentials(request.body);
    const user = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT USER_ID, NAME, USERNAME, PASSWORD_HASH, USER_TYPE, PHONE
        FROM SYSTEM_USER
        WHERE USERNAME = :username AND IS_ACTIVE = 'Y'
      `, { username: input.username });
      return rows[0];
    });

    if (!user || !(await verifyPassword(input.password, String(user.PASSWORD_HASH)))) {
      throw new HttpError(401, 'Invalid username or password');
    }

    const session = createSession({
      kind: 'passenger',
      userId: Number(user.USER_ID),
      username: String(user.USERNAME),
      displayName: String(user.NAME),
    });
    response.status(200).json({
      token: session.token,
      token_type: 'Bearer',
      expires_at: new Date(session.expiresAt).toISOString(),
      user: {
        user_id: Number(user.USER_ID),
        name: String(user.NAME),
        username: String(user.USERNAME),
        user_type: String(user.USER_TYPE),
        phone: String(user.PHONE),
      },
    });
  }));

  router.post('/driver/login', asyncHandler(async (request, response) => {
    const input = credentials(request.body);
    const employee = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT EMPLOYEE_ID, FULL_NAME, USERNAME, PASSWORD_HASH, POSITION_ID
        FROM EMPLOYEE
        WHERE USERNAME = :username AND IS_ACTIVE = 'Y'
      `, { username: input.username });
      return rows[0];
    });

    if (!employee || !(await verifyPassword(input.password, String(employee.PASSWORD_HASH)))) {
      throw new HttpError(401, 'Invalid username or password');
    }

    const hasDriverScreenPermission = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT 1 AS ALLOWED
        FROM ROLE_PERMISSION RP
        JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
        WHERE RP.POSITION_ID = :positionId
          AND S.SCREEN_CODE = :screenCode
          AND RP.CAN_VIEW = 'Y'
      `, { positionId: Number(employee.POSITION_ID), screenCode: DRIVER_SCREEN_CODE });
      return rows.length > 0;
    });

    if (!hasDriverScreenPermission) {
      throw new HttpError(403, 'ชื่อผู้ใช้และรหัสผ่านถูกต้อง แต่ตำแหน่งนี้ยังไม่ได้รับสิทธิ์หน้าจอคนขับ (8820) กรุณาให้ผู้ดูแลระบบกำหนดสิทธิ์ก่อน');
    }

    const session = createSession({
      kind: 'driver',
      userId: String(employee.EMPLOYEE_ID),
      username: String(employee.USERNAME),
      displayName: String(employee.FULL_NAME),
      employeePositionId: Number(employee.POSITION_ID),
    });
    response.status(200).json({
      token: session.token,
      token_type: 'Bearer',
      expires_at: new Date(session.expiresAt).toISOString(),
      user: {
        employee_id: String(employee.EMPLOYEE_ID),
        full_name: String(employee.FULL_NAME),
        username: String(employee.USERNAME),
        position_id: Number(employee.POSITION_ID),
      },
    });
  }));

  router.post('/admin/login', asyncHandler(async (request, response) => {
    const input = credentials(request.body);
    const employee = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT EMPLOYEE_ID, FULL_NAME, USERNAME, PASSWORD_HASH, POSITION_ID, PHONE, EMAIL, DEPARTMENT_ID
        FROM EMPLOYEE
        WHERE (USERNAME = :username OR EMPLOYEE_ID = :username) AND IS_ACTIVE = 'Y'
      `, { username: input.username });
      return rows[0];
    });
    if (!employee || !(await verifyPassword(input.password, String(employee.PASSWORD_HASH)))) {
      throw new HttpError(401, 'Invalid username or password');
    }

    const hasAdminPermission = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT 1 AS ALLOWED
        FROM ROLE_PERMISSION RP
        JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
        WHERE RP.POSITION_ID = :positionId
          AND S.SCREEN_CODE IN (:employeeCode, :positionCode, :departmentCode)
          AND RP.CAN_VIEW = 'Y'
        FETCH FIRST 1 ROW ONLY
      `, { positionId: Number(employee.POSITION_ID), employeeCode: ADMIN_MASTER_SCREEN_CODES[0], positionCode: ADMIN_MASTER_SCREEN_CODES[1], departmentCode: ADMIN_MASTER_SCREEN_CODES[2] });
      return rows.length > 0;
    });
    if (!hasAdminPermission) throw new HttpError(403, 'Admin master-data access is not assigned');

    const session = createSession({
      kind: 'admin',
      userId: String(employee.EMPLOYEE_ID),
      username: String(employee.USERNAME),
      displayName: String(employee.FULL_NAME),
      employeePositionId: Number(employee.POSITION_ID),
    });
    response.status(200).json({
      token: session.token,
      token_type: 'Bearer',
      expires_at: new Date(session.expiresAt).toISOString(),
      user: {
        employee_id: String(employee.EMPLOYEE_ID),
        full_name: String(employee.FULL_NAME),
        username: String(employee.USERNAME),
        position_id: Number(employee.POSITION_ID),
        department_id: Number(employee.DEPARTMENT_ID),
        phone: String(employee.PHONE ?? ''),
        email: String(employee.EMAIL ?? ''),
      },
    });
  }));

  router.get('/me', requireAuth(), (_request, response) => {
    response.status(200).json({ user: publicSession(sessionFrom(response)) });
  });

  router.post('/logout', requireAuth(), (_request, response) => {
    const session = sessionFrom(response);
    deleteSession(session.token);
    response.status(200).json({ status: 'ok' });
  });

  return router;
}
