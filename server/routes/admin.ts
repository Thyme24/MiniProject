import { randomInt } from 'node:crypto';
import { Router, RequestHandler } from 'express';
import oracledb from 'oracledb';
import { hashPassword } from '../auth/password';
import { withConnection, withTransaction, queryRows, DbRow } from '../db/query';
import { asyncHandler, HttpError } from '../http/errors';
import { requireAuth, sessionFrom } from '../middleware/requireAuth';

const EMPLOYEE_SCREEN = '1101';
const POSITION_SCREEN = '1102';
const DEPARTMENT_SCREEN = '1103';
const RBAC_SCREEN = '9102';
const TRIP_SCREEN = '3456';
const ROUTE_SCREEN = '6794';

function requireScreenEdit(pool: oracledb.Pool, screenCode: string): RequestHandler {
  return asyncHandler(async (_request, response, next) => {
    const session = sessionFrom(response);
    const allowed = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT 1 AS ALLOWED
        FROM ROLE_PERMISSION RP
        JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
        WHERE RP.POSITION_ID = :positionId
          AND S.SCREEN_CODE = :screenCode
          AND RP.CAN_EDIT = 'Y'
          AND NOT EXISTS (
            SELECT 1 FROM WEB_HIDDEN_RECORD H
            WHERE H.ENTITY_NAME = 'permission' AND H.RECORD_KEY = TO_CHAR(RP.PERMISSION_ID) AND H.OWNER_ID = '*'
          )
      `, { positionId: Number(session.employeePositionId), screenCode });
      return rows.length > 0;
    });
    if (!allowed) throw new HttpError(403, 'Edit permission is not assigned for this master data.');
    next();
  });
}

function textField(value: unknown, name: string, maxLength: number, required = true): string {
  if (typeof value !== 'string') {
    if (!required && (value === null || value === undefined)) return '';
    throw new HttpError(400, `${name} is required`);
  }
  const result = value.trim();
  if ((!result && required) || result.length > maxLength) {
    throw new HttpError(400, `${name} is required and must be at most ${maxLength} characters`);
  }
  return result;
}

function mapOracleError(error: unknown): never {
  const errorNum = typeof error === 'object' && error !== null && 'errorNum' in error
    ? Number((error as { errorNum: unknown }).errorNum)
    : undefined;
  if (errorNum === 1) throw new HttpError(409, 'ข้อมูลซ้ำ กรุณาตรวจสอบรหัสหรือชื่อที่กรอก');
  if (errorNum === 2291) throw new HttpError(400, 'ไม่พบฝ่ายหรือแผนก/ตำแหน่งที่เลือกใน Oracle');
  throw error;
}

export function createAdminRouter(pool: oracledb.Pool): Router {
  const router = Router();
  router.use(requireAuth('admin'));

  router.get('/masters', asyncHandler(async (_request, response) => {
    const masters = await withConnection(pool, async (connection) => {
      const [employeeRows, positionRows, departmentRows, permissionRows, vehicleRows, vehicleTypeRows, routeRows, stopRows, routeStopRows, tripRows] = await Promise.all([
        queryRows<DbRow>(connection, `
          SELECT EMPLOYEE_ID, FULL_NAME, USERNAME, PHONE, EMAIL, DEPARTMENT_ID, POSITION_ID
          FROM EMPLOYEE E WHERE E.IS_ACTIVE = 'Y'
            AND NOT EXISTS (
              SELECT 1 FROM WEB_HIDDEN_RECORD H
              WHERE H.ENTITY_NAME = 'employee' AND H.RECORD_KEY = E.EMPLOYEE_ID AND H.OWNER_ID = '*'
            ) ORDER BY E.EMPLOYEE_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT P.POSITION_ID, P.POSITION_NAME AS NAME FROM POSITION P
          WHERE NOT EXISTS (
            SELECT 1 FROM WEB_HIDDEN_RECORD H
            WHERE H.ENTITY_NAME = 'position' AND H.RECORD_KEY = TO_CHAR(P.POSITION_ID) AND H.OWNER_ID = '*'
          ) ORDER BY P.POSITION_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT D.DEPARTMENT_ID, D.DEPARTMENT_NAME AS NAME FROM DEPARTMENT D
          WHERE NOT EXISTS (
            SELECT 1 FROM WEB_HIDDEN_RECORD H
            WHERE H.ENTITY_NAME = 'department' AND H.RECORD_KEY = TO_CHAR(D.DEPARTMENT_ID) AND H.OWNER_ID = '*'
          ) ORDER BY D.DEPARTMENT_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT RP.PERMISSION_ID, RP.POSITION_ID, S.SCREEN_ID, S.SCREEN_CODE,
                 RP.CAN_VIEW, RP.CAN_EDIT
          FROM ROLE_PERMISSION RP JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
          WHERE NOT EXISTS (
            SELECT 1 FROM WEB_HIDDEN_RECORD H
            WHERE H.ENTITY_NAME = 'permission' AND H.RECORD_KEY = TO_CHAR(RP.PERMISSION_ID) AND H.OWNER_ID = '*'
          )
        `),
        queryRows<DbRow>(connection, `
          SELECT V.VEHICLE_ID, V.LICENSE_PLATE, V.CAPACITY, V.STATUS, VT.NAME AS TYPE
          FROM VEHICLE V
          JOIN VEHICLE_TYPE VT ON VT.VEHICLE_TYPE_ID = V.VEHICLE_TYPE_ID
          ORDER BY V.VEHICLE_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT VEHICLE_TYPE_ID, NAME FROM VEHICLE_TYPE ORDER BY VEHICLE_TYPE_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT ROUTE_ID, NAME, TOTAL_TIME, STATUS FROM ROUTE ORDER BY ROUTE_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT STOP_ID, NAME, DESCRIPTION AS DETAIL, STATUS
          FROM STOP ORDER BY STOP_ID
        `),
        queryRows<DbRow>(connection, `
          SELECT ROUTE_STOP_ID, ROUTE_ID, STOP_ID, STOP_ORDER, MINUTES_FROM_PREV
          FROM ROUTE_STOP ORDER BY ROUTE_ID, STOP_ORDER
        `),
        queryRows<DbRow>(connection, `
          SELECT T.TRIP_ID, T.ROUTE_ID, T.DRIVER_ID, T.VEHICLE_ID,
                 TO_CHAR(T.DEPARTURE_AT, 'YYYY-MM-DD') AS SERVICE_DATE,
                 TO_CHAR(T.DEPARTURE_AT, 'HH24:MI') AS DEPARTURE_TIME, T.STATUS
          FROM TRIP T ORDER BY T.DEPARTURE_AT DESC
        `),
      ]);
      return { employees: employeeRows, positions: positionRows, departments: departmentRows, permissions: permissionRows, vehicles: vehicleRows, vehicleTypes: vehicleTypeRows, routes: routeRows, stops: stopRows, routeStops: routeStopRows, trips: tripRows };
    });
    response.status(200).json(masters);
  }));

  router.post('/employees', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const fullname = textField(data?.fullname, 'ชื่อพนักงาน', 150);
    const username = textField(data?.username, 'Username', 50);
    const phone = textField(data?.phone, 'เบอร์โทรศัพท์', 20, false);
    const email = textField(data?.email, 'อีเมล', 100, false);
    const password = textField(data?.password, 'รหัสผ่าน', 128);
    const departmentId = Number(data?.department_id);
    const positionId = Number(data?.position_id);
    if (!Number.isSafeInteger(departmentId) || departmentId <= 0 || !Number.isSafeInteger(positionId) || positionId <= 0) {
      throw new HttpError(400, 'ฝ่าย/แผนกและตำแหน่งไม่ถูกต้อง');
    }
    if (password.length < 8) throw new HttpError(400, 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'รูปแบบอีเมลไม่ถูกต้อง');

    const passwordHash = await hashPassword(password);
    try {
      const employee = await withConnection(pool, async (connection) => {
        let employeeId = '';
        for (let attempt = 0; attempt < 5; attempt++) {
          const candidate = `E${randomInt(0, 1_000_000_000).toString().padStart(9, '0')}`;
          const existing = await queryRows<DbRow>(connection, `SELECT 1 FROM EMPLOYEE WHERE EMPLOYEE_ID = :employeeId`, { employeeId: candidate });
          if (existing.length === 0) { employeeId = candidate; break; }
        }
        if (!employeeId) throw new HttpError(503, 'ไม่สามารถสร้างรหัสพนักงานได้ กรุณาลองอีกครั้ง');
        await connection.execute(`
          INSERT INTO EMPLOYEE (EMPLOYEE_ID, FULL_NAME, USERNAME, PASSWORD_HASH, PHONE, EMAIL, DEPARTMENT_ID, POSITION_ID)
          VALUES (:employeeId, :fullname, :username, :passwordHash, :phone, :email, :departmentId, :positionId)
        `, { employeeId, fullname, username, passwordHash, phone: phone || null, email: email || null, departmentId, positionId }, { autoCommit: true });
        return { employee_id: employeeId, fullname, username, phone, email, department_id: departmentId, position_id: positionId };
      });
      response.status(201).json({ employee });
    } catch (error) {
      mapOracleError(error);
    }
  }));

  router.put('/employees/:employeeId', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const employeeId = textField(request.params.employeeId, 'รหัสพนักงาน', 20);
    const data = request.body as Record<string, unknown> | null;
    const fullname = textField(data?.fullname, 'ชื่อพนักงาน', 150);
    const username = textField(data?.username, 'Username', 50);
    const phone = textField(data?.phone, 'เบอร์โทรศัพท์', 20, false);
    const email = textField(data?.email, 'อีเมล', 100, false);
    const password = typeof data?.password === 'string' ? data.password : '';
    const departmentId = Number(data?.department_id);
    const positionId = Number(data?.position_id);
    if (!Number.isSafeInteger(departmentId) || departmentId <= 0 || !Number.isSafeInteger(positionId) || positionId <= 0) {
      throw new HttpError(400, 'ฝ่าย/แผนกและตำแหน่งไม่ถูกต้อง');
    }
    if (password && password.length < 8) throw new HttpError(400, 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร');
    if (password.length > 128) throw new HttpError(400, 'รหัสผ่านต้องมีความยาวไม่เกิน 128 ตัวอักษร');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'รูปแบบอีเมลไม่ถูกต้อง');

    try {
      const employee = await withTransaction(pool, async (connection) => {
        const existing = await queryRows<DbRow>(connection, `
          SELECT EMPLOYEE_ID FROM EMPLOYEE WHERE EMPLOYEE_ID = :employeeId FOR UPDATE
        `, { employeeId });
        if (!existing.length) throw new HttpError(404, 'ไม่พบพนักงานที่ต้องการแก้ไข');

        const passwordHash = password ? await hashPassword(password) : null;
        const passwordUpdate = passwordHash ? ', PASSWORD_HASH = :passwordHash' : '';
        await connection.execute(`
          UPDATE EMPLOYEE
          SET FULL_NAME = :fullname,
              USERNAME = :username,
              PHONE = :phone,
              EMAIL = :email,
              DEPARTMENT_ID = :departmentId,
              POSITION_ID = :positionId,
              UPDATED_AT = SYSTIMESTAMP${passwordUpdate}
          WHERE EMPLOYEE_ID = :employeeId
        `, {
          employeeId,
          fullname,
          username,
          phone: phone || null,
          email: email || null,
          departmentId,
          positionId,
          ...(passwordHash ? { passwordHash } : {}),
        });
        const rows = await queryRows<DbRow>(connection, `
          SELECT EMPLOYEE_ID, FULL_NAME, USERNAME, PHONE, EMAIL, DEPARTMENT_ID, POSITION_ID
          FROM EMPLOYEE WHERE EMPLOYEE_ID = :employeeId
        `, { employeeId });
        const row = rows[0];
        return {
          employee_id: String(row.EMPLOYEE_ID),
          fullname: String(row.FULL_NAME),
          username: String(row.USERNAME),
          phone: String(row.PHONE ?? ''),
          email: String(row.EMAIL ?? ''),
          department_id: Number(row.DEPARTMENT_ID),
          position_id: Number(row.POSITION_ID),
        };
      });
      response.status(200).json({ employee });
    } catch (error) {
      mapOracleError(error);
    }
  }));

  router.post('/employees/:employeeId/hide', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const employeeId = textField(request.params.employeeId, 'รหัสพนักงาน', 20);
    await withTransaction(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `SELECT EMPLOYEE_ID FROM EMPLOYEE WHERE EMPLOYEE_ID = :employeeId FOR UPDATE`, { employeeId });
      if (!rows[0]) throw new HttpError(404, 'ไม่พบพนักงานที่ต้องการซ่อน');
      await connection.execute(`
        MERGE INTO WEB_HIDDEN_RECORD target
        USING (SELECT 'employee' ENTITY_NAME, :employeeId RECORD_KEY, '*' OWNER_ID FROM dual) source
        ON (target.ENTITY_NAME = source.ENTITY_NAME AND target.RECORD_KEY = source.RECORD_KEY AND target.OWNER_ID = source.OWNER_ID)
        WHEN NOT MATCHED THEN INSERT (ENTITY_NAME, RECORD_KEY, OWNER_ID)
          VALUES (source.ENTITY_NAME, source.RECORD_KEY, source.OWNER_ID)
      `, { employeeId });
    });
    response.status(200).json({ employee_id: employeeId, hidden: true });
  }));

  router.post('/routes', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const name = textField(data?.name, 'ชื่อเส้นทาง', 150);
    const status = Number(data?.status ?? 1);
    if (![0, 1].includes(status)) throw new HttpError(400, 'สถานะเส้นทางไม่ถูกต้อง');

    const route = await withConnection(pool, async (connection) => {
      const duplicate = await queryRows<DbRow>(connection, `
        SELECT 1 FROM ROUTE WHERE LOWER(NAME) = LOWER(:name)
      `, { name });
      if (duplicate.length) throw new HttpError(409, 'ชื่อเส้นทางนี้มีอยู่แล้ว');
      const result = await connection.execute(`
        INSERT INTO ROUTE (NAME, STATUS, TOTAL_TIME) VALUES (:name, :status, 0)
        RETURNING ROUTE_ID INTO :routeId
      `, {
        name,
        status,
        routeId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
      }, { autoCommit: true });
      return {
        route_id: Number((result.outBinds as { routeId: number[] }).routeId[0]),
        name,
        total_time: 0,
        status,
      };
    });
    response.status(201).json({ route });
  }));

  router.put('/routes/:routeId', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const routeId = Number(request.params.routeId);
    const data = request.body as Record<string, unknown> | null;
    const name = textField(data?.name, 'ชื่อเส้นทาง', 150);
    const status = Number(data?.status ?? 1);
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'รหัสเส้นทางไม่ถูกต้อง');
    if (![0, 1].includes(status)) throw new HttpError(400, 'สถานะเส้นทางไม่ถูกต้อง');

    const route = await withConnection(pool, async (connection) => {
      const duplicate = await queryRows<DbRow>(connection, `
        SELECT 1 FROM ROUTE WHERE LOWER(NAME) = LOWER(:name) AND ROUTE_ID <> :routeId
      `, { name, routeId });
      if (duplicate.length) throw new HttpError(409, 'ชื่อเส้นทางนี้มีอยู่แล้ว');
      const result = await connection.execute(`
        UPDATE ROUTE SET NAME = :name, STATUS = :status WHERE ROUTE_ID = :routeId
      `, { name, status, routeId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบเส้นทางที่ต้องการแก้ไข');
      return { route_id: routeId, name, total_time: 0, status };
    });
    response.status(200).json({ route });
  }));

  router.delete('/routes/:routeId', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const routeId = Number(request.params.routeId);
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'รหัสเส้นทางไม่ถูกต้อง');

    await withTransaction(pool, async (connection) => {
      const activeTrips = await queryRows<DbRow>(connection, `
        SELECT 1 FROM TRIP WHERE ROUTE_ID = :routeId AND STATUS IN (1, 2, 3)
      `, { routeId });
      if (activeTrips.length) throw new HttpError(409, 'มีรอบรถใช้งานเส้นทางนี้อยู่ ไม่สามารถลบได้');
      const result = await connection.execute(`DELETE FROM ROUTE WHERE ROUTE_ID = :routeId`, { routeId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบเส้นทางที่ต้องการลบ');
    });
    response.status(200).json({ route_id: routeId, deleted: true });
  }));

  router.post('/stops', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const name = textField(data?.name, 'ชื่อจุดจอด', 150);
    const description = typeof data?.description === 'string' ? data.description.trim() : '';
    const status = Number(data?.status ?? 1);
    if (![0, 1].includes(status)) throw new HttpError(400, 'สถานะจุดจอดไม่ถูกต้อง');

    const stop = await withConnection(pool, async (connection) => {
      const duplicate = await queryRows<DbRow>(connection, `
        SELECT 1 FROM STOP WHERE LOWER(NAME) = LOWER(:name)
      `, { name });
      if (duplicate.length) throw new HttpError(409, 'ชื่อตัวจุดจอดนี้มีอยู่แล้ว');
      const result = await connection.execute(`
        INSERT INTO STOP (NAME, DESCRIPTION, STATUS) VALUES (:name, :description, :status)
        RETURNING STOP_ID INTO :stopId
      `, {
        name,
        description,
        status,
        stopId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
      }, { autoCommit: true });
      return {
        stop_id: Number((result.outBinds as { stopId: number[] }).stopId[0]),
        name,
        detail: description,
        status,
      };
    });
    response.status(201).json({ stop });
  }));

  router.put('/stops/:stopId', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const stopId = Number(request.params.stopId);
    const data = request.body as Record<string, unknown> | null;
    const name = textField(data?.name, 'ชื่อจุดจอด', 150);
    const description = typeof data?.description === 'string' ? data.description.trim() : '';
    const status = Number(data?.status ?? 1);
    if (!Number.isSafeInteger(stopId) || stopId < 1) throw new HttpError(400, 'รหัสจุดจอดไม่ถูกต้อง');
    if (![0, 1].includes(status)) throw new HttpError(400, 'สถานะจุดจอดไม่ถูกต้อง');

    const stop = await withConnection(pool, async (connection) => {
      const duplicate = await queryRows<DbRow>(connection, `
        SELECT 1 FROM STOP WHERE LOWER(NAME) = LOWER(:name) AND STOP_ID <> :stopId
      `, { name, stopId });
      if (duplicate.length) throw new HttpError(409, 'ชื่อตัวจุดจอดนี้มีอยู่แล้ว');
      const result = await connection.execute(`
        UPDATE STOP SET NAME = :name, DESCRIPTION = :description, STATUS = :status WHERE STOP_ID = :stopId
      `, { name, description, status, stopId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบจุดจอดที่ต้องการแก้ไข');
      return { stop_id: stopId, name, detail: description, status };
    });
    response.status(200).json({ stop });
  }));

  router.delete('/stops/:stopId', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const stopId = Number(request.params.stopId);
    if (!Number.isSafeInteger(stopId) || stopId < 1) throw new HttpError(400, 'รหัสจุดจอดไม่ถูกต้อง');

    await withTransaction(pool, async (connection) => {
      const routeUsage = await queryRows<DbRow>(connection, `SELECT 1 FROM ROUTE_STOP WHERE STOP_ID = :stopId FETCH FIRST 1 ROW ONLY`, { stopId });
      if (routeUsage.length) throw new HttpError(409, 'จุดจอดนี้ถูกใช้ในเส้นทางอยู่ ไม่สามารถลบได้');
      const result = await connection.execute(`DELETE FROM STOP WHERE STOP_ID = :stopId`, { stopId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบจุดจอดที่ต้องการลบ');
    });
    response.status(200).json({ stop_id: stopId, deleted: true });
  }));

  router.post('/routes/:routeId/stops', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const routeId = Number(request.params.routeId);
    const data = request.body as Record<string, unknown> | null;
    const stopId = Number(data?.stop_id);
    const stopOrder = Number(data?.stop_order ?? 1);
    const minutesFromPrev = Number(data?.minutes_from_prev ?? 0);
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'รหัสเส้นทางไม่ถูกต้อง');
    if (!Number.isSafeInteger(stopId) || stopId < 1) throw new HttpError(400, 'รหัสจุดจอดไม่ถูกต้อง');
    if (!Number.isSafeInteger(stopOrder) || stopOrder < 1) throw new HttpError(400, 'ลำดับจุดจอดไม่ถูกต้อง');
    if (!Number.isSafeInteger(minutesFromPrev) || minutesFromPrev < 0) throw new HttpError(400, 'ระยะเวลาจากจุดก่อนหน้าไม่ถูกต้อง');

    const routeStop = await withConnection(pool, async (connection) => {
      const routeRows = await queryRows<DbRow>(connection, `SELECT ROUTE_ID FROM ROUTE WHERE ROUTE_ID = :routeId`, { routeId });
      const stopRows = await queryRows<DbRow>(connection, `SELECT STOP_ID FROM STOP WHERE STOP_ID = :stopId AND STATUS = 1`, { stopId });
      if (!routeRows.length) throw new HttpError(404, 'ไม่พบเส้นทาง');
      if (!stopRows.length) throw new HttpError(404, 'ไม่พบจุดจอดที่พร้อมใช้งาน');
      const duplicateOrder = await queryRows<DbRow>(connection, `
        SELECT 1 FROM ROUTE_STOP WHERE ROUTE_ID = :routeId AND STOP_ORDER = :stopOrder
      `, { routeId, stopOrder });
      if (duplicateOrder.length) throw new HttpError(409, 'ลำดับจุดจอดในเส้นทางนี้ซ้ำกัน');
      const result = await connection.execute(`
        INSERT INTO ROUTE_STOP (ROUTE_ID, STOP_ID, STOP_ORDER, MINUTES_FROM_PREV)
        VALUES (:routeId, :stopId, :stopOrder, :minutesFromPrev)
        RETURNING ROUTE_STOP_ID INTO :routeStopId
      `, {
        routeId,
        stopId,
        stopOrder,
        minutesFromPrev,
        routeStopId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
      }, { autoCommit: true });
      const routeStopId = Number((result.outBinds as { routeStopId: number[] }).routeStopId[0]);
      return { route_stop_id: routeStopId, route_id: routeId, stop_id: stopId, stop_order: stopOrder, minutes_from_prev: minutesFromPrev };
    });
    response.status(201).json({ routeStop });
  }));

  router.put('/routes/:routeId/stops/:routeStopId', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const routeId = Number(request.params.routeId);
    const routeStopId = Number(request.params.routeStopId);
    const data = request.body as Record<string, unknown> | null;
    const stopId = Number(data?.stop_id);
    const stopOrder = Number(data?.stop_order ?? 1);
    const minutesFromPrev = Number(data?.minutes_from_prev ?? 0);
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'รหัสเส้นทางไม่ถูกต้อง');
    if (!Number.isSafeInteger(routeStopId) || routeStopId < 1) throw new HttpError(400, 'รหัสจุดจอดในเส้นทางไม่ถูกต้อง');
    if (!Number.isSafeInteger(stopId) || stopId < 1) throw new HttpError(400, 'รหัสจุดจอดไม่ถูกต้อง');
    if (!Number.isSafeInteger(stopOrder) || stopOrder < 1) throw new HttpError(400, 'ลำดับจุดจอดไม่ถูกต้อง');
    if (!Number.isSafeInteger(minutesFromPrev) || minutesFromPrev < 0) throw new HttpError(400, 'ระยะเวลาจากจุดก่อนหน้าไม่ถูกต้อง');

    const routeStop = await withConnection(pool, async (connection) => {
      const result = await connection.execute(`
        UPDATE ROUTE_STOP
        SET STOP_ID = :stopId,
            STOP_ORDER = :stopOrder,
            MINUTES_FROM_PREV = :minutesFromPrev
        WHERE ROUTE_STOP_ID = :routeStopId AND ROUTE_ID = :routeId
      `, { routeId, routeStopId, stopId, stopOrder, minutesFromPrev });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบจุดจอดในเส้นทางนี้');
      const duplicate = await queryRows<DbRow>(connection, `
        SELECT 1 FROM ROUTE_STOP WHERE ROUTE_ID = :routeId AND STOP_ORDER = :stopOrder AND ROUTE_STOP_ID <> :routeStopId
      `, { routeId, stopOrder, routeStopId });
      if (duplicate.length) throw new HttpError(409, 'ลำดับจุดจอดในเส้นทางนี้ซ้ำกัน');
      return { route_stop_id: routeStopId, route_id: routeId, stop_id: stopId, stop_order: stopOrder, minutes_from_prev: minutesFromPrev };
    });
    response.status(200).json({ routeStop });
  }));

  router.delete('/routes/:routeId/stops/:routeStopId', requireScreenEdit(pool, ROUTE_SCREEN), asyncHandler(async (request, response) => {
    const routeId = Number(request.params.routeId);
    const routeStopId = Number(request.params.routeStopId);
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'รหัสเส้นทางไม่ถูกต้อง');
    if (!Number.isSafeInteger(routeStopId) || routeStopId < 1) throw new HttpError(400, 'รหัสจุดจอดในเส้นทางไม่ถูกต้อง');

    await withTransaction(pool, async (connection) => {
      const result = await connection.execute(`DELETE FROM ROUTE_STOP WHERE ROUTE_STOP_ID = :routeStopId AND ROUTE_ID = :routeId`, { routeStopId, routeId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบจุดจอดในเส้นทางนี้');
    });
    response.status(200).json({ route_id: routeId, route_stop_id: routeStopId, deleted: true });
  }));

  router.post('/vehicles', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const vehicleId = textField(data?.vehicle_id, 'รหัสยานพาหนะ', 20);
    const licensePlate = textField(data?.license_plate, 'ทะเบียนรถ', 50);
    const type = data?.type;
    const capacity = Number(data?.capacity);
    if (type !== 'รถตู้' && type !== 'รถบัส') throw new HttpError(400, 'ประเภทยานพาหนะไม่ถูกต้อง');
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 999) {
      throw new HttpError(400, 'ความจุต้องอยู่ระหว่าง 1 ถึง 999 ที่นั่ง');
    }

    try {
      await withConnection(pool, async (connection) => {
        const types = await queryRows<DbRow>(connection, `
          SELECT VEHICLE_TYPE_ID FROM VEHICLE_TYPE WHERE NAME = :type
        `, { type });
        if (!types.length) throw new HttpError(400, 'ไม่พบประเภทยานพาหนะนี้ใน Oracle');
        await connection.execute(`
          INSERT INTO VEHICLE (VEHICLE_ID, LICENSE_PLATE, CAPACITY, STATUS, VEHICLE_TYPE_ID)
          VALUES (:vehicleId, :licensePlate, :capacity, 1, :vehicleTypeId)
        `, {
          vehicleId,
          licensePlate,
          capacity,
          vehicleTypeId: Number(types[0].VEHICLE_TYPE_ID),
        }, { autoCommit: true });
      });
      response.status(201).json({ vehicle: {
        vehicle_id: vehicleId,
        license_plate: licensePlate,
        type,
        capacity,
        status: 1,
      } });
    } catch (error) {
      const errorNum = typeof error === 'object' && error !== null && 'errorNum' in error
        ? Number((error as { errorNum: unknown }).errorNum)
        : undefined;
      if (errorNum === 1) throw new HttpError(409, 'รหัสยานพาหนะหรือทะเบียนรถนี้มีอยู่แล้ว');
      throw error;
    }
  }));

  router.put('/vehicles/:vehicleId', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const vehicleId = textField(request.params.vehicleId, 'รหัสยานพาหนะ', 20);
    const data = request.body as Record<string, unknown> | null;
    const licensePlate = textField(data?.license_plate, 'ทะเบียนรถ', 50);
    const type = data?.type;
    const capacity = Number(data?.capacity);
    if (type !== 'รถตู้' && type !== 'รถบัส') throw new HttpError(400, 'ประเภทยานพาหนะไม่ถูกต้อง');
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 999) {
      throw new HttpError(400, 'ความจุต้องอยู่ระหว่าง 1 ถึง 999 ที่นั่ง');
    }

    try {
      const vehicle = await withTransaction(pool, async (connection) => {
        const existing = await queryRows<DbRow>(connection, `
          SELECT VEHICLE_ID FROM VEHICLE WHERE VEHICLE_ID = :vehicleId FOR UPDATE
        `, { vehicleId });
        if (!existing[0]) throw new HttpError(404, 'ไม่พบยานพาหนะ');
        const types = await queryRows<DbRow>(connection, `
          SELECT VEHICLE_TYPE_ID FROM VEHICLE_TYPE WHERE NAME = :type
        `, { type });
        if (!types[0]) throw new HttpError(400, 'ไม่พบประเภทยานพาหนะนี้ใน Oracle');
        const overCapacity = await queryRows<DbRow>(connection, `
          SELECT T.TRIP_ID, NVL(SUM(BD.SEAT_COUNT), 0) AS BOOKED_SEATS
          FROM TRIP T
          JOIN BOOKING_DETAIL BD ON BD.TRIP_ID = T.TRIP_ID
          WHERE T.VEHICLE_ID = :vehicleId
            AND T.STATUS IN (1, 2)
            AND BD.STATUS_CODE IN (1, 2)
          GROUP BY T.TRIP_ID
          HAVING SUM(BD.SEAT_COUNT) > :capacity
        `, { vehicleId, capacity });
        if (overCapacity.length) {
          throw new HttpError(409, `ความจุใหม่น้อยกว่าจำนวนที่จองในรอบ #${Number(overCapacity[0].TRIP_ID)}`);
        }
        await connection.execute(`
          UPDATE VEHICLE
          SET LICENSE_PLATE = :licensePlate,
              CAPACITY = :capacity,
              VEHICLE_TYPE_ID = :vehicleTypeId
          WHERE VEHICLE_ID = :vehicleId
        `, { vehicleId, licensePlate, capacity, vehicleTypeId: Number(types[0].VEHICLE_TYPE_ID) });
        return { vehicle_id: vehicleId, license_plate: licensePlate, type, capacity };
      });
      response.status(200).json({ vehicle });
    } catch (error) {
      const errorNum = typeof error === 'object' && error !== null && 'errorNum' in error
        ? Number((error as { errorNum: unknown }).errorNum)
        : undefined;
      if (errorNum === 1) throw new HttpError(409, 'ทะเบียนรถนี้มีอยู่แล้ว');
      throw error;
    }
  }));

  router.post('/vehicles/:vehicleId/status', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const vehicleId = textField(request.params.vehicleId, 'รหัสยานพาหนะ', 20);
    const status = Number((request.body as Record<string, unknown> | null)?.status);
    if (![0, 1].includes(status)) throw new HttpError(400, 'สถานะยานพาหนะไม่ถูกต้อง');

    await withTransaction(pool, async (connection) => {
      const vehicles = await queryRows<DbRow>(connection, `
        SELECT VEHICLE_ID, STATUS FROM VEHICLE WHERE VEHICLE_ID = :vehicleId FOR UPDATE
      `, { vehicleId });
      if (!vehicles[0]) throw new HttpError(404, 'ไม่พบยานพาหนะ');
      if (status === 0) {
        const assignedTrips = await queryRows<DbRow>(connection, `
          SELECT TRIP_ID, STATUS
          FROM TRIP T
          WHERE T.VEHICLE_ID = :vehicleId
            AND T.STATUS IN (1, 2)
          FETCH FIRST 1 ROW ONLY
        `, { vehicleId });
        if (assignedTrips.length) {
          const tripStatus = Number(assignedTrips[0].STATUS);
          throw new HttpError(409, `ไม่สามารถปิดรถได้ เพราะยังผูกกับรอบ #${Number(assignedTrips[0].TRIP_ID)}${tripStatus === 2 ? ' ที่กำลังเดินทาง' : ' ที่ยังเปิดอยู่'} กรุณาจัดการรอบนั้นก่อน`);
        }
      }
      await connection.execute(`UPDATE VEHICLE SET STATUS = :status WHERE VEHICLE_ID = :vehicleId`, { status, vehicleId });
    });
    response.status(200).json({ vehicle_id: vehicleId, status });
  }));

  router.post('/vehicle-types', requireScreenEdit(pool, EMPLOYEE_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const name = data?.name;
    if (name !== 'รถตู้' && name !== 'รถบัส') throw new HttpError(400, 'ชื่อประเภทยานพาหนะไม่ถูกต้อง');

    try {
      const vehicleType = await withConnection(pool, async (connection) => {
        const result = await connection.execute(`
          INSERT INTO VEHICLE_TYPE (NAME) VALUES (:name)
          RETURNING VEHICLE_TYPE_ID INTO :vehicleTypeId
        `, {
          name,
          vehicleTypeId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        }, { autoCommit: true });
        return {
          vehicle_type_id: Number((result.outBinds as { vehicleTypeId: number[] }).vehicleTypeId[0]),
          name,
        };
      });
      response.status(201).json({ vehicleType });
    } catch (error) {
      const errorNum = typeof error === 'object' && error !== null && 'errorNum' in error
        ? Number((error as { errorNum: unknown }).errorNum)
        : undefined;
      if (errorNum === 1) throw new HttpError(409, `ประเภทยานพาหนะ ${name} มีอยู่แล้ว`);
      if (errorNum === 2290) throw new HttpError(400, 'Oracle ไม่อนุญาตให้เพิ่มประเภทยานพาหนะนี้');
      throw error;
    }
  }));

  router.post('/permissions', requireScreenEdit(pool, RBAC_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const positionId = Number(data?.position_id);
    const screenCode = typeof data?.screen_code === 'string' ? data.screen_code.trim() : '';
    const canView = data?.can_view === true;
    const canEdit = data?.can_edit === true;
    if (!Number.isSafeInteger(positionId) || positionId < 1 || !/^\d{4}$/.test(screenCode)) {
      throw new HttpError(400, 'ตำแหน่งหรือหน้าจอไม่ถูกต้อง');
    }
    if (canEdit && !canView) throw new HttpError(400, 'สิทธิ์แก้ไขต้องเปิดสิทธิ์ดูด้วย');

    const permission = await withTransaction(pool, async (connection) => {
      const screenRows = await queryRows<DbRow>(connection, `
        SELECT SCREEN_ID FROM SCREEN WHERE SCREEN_CODE = :screenCode
      `, { screenCode });
      if (!screenRows.length) throw new HttpError(404, 'ไม่พบหน้าจอนี้ใน Oracle');
      const oracleScreenId = Number(screenRows[0].SCREEN_ID);
      await connection.execute(`
        MERGE INTO ROLE_PERMISSION target
        USING (SELECT :positionId POSITION_ID, :oracleScreenId SCREEN_ID FROM dual) source
        ON (target.POSITION_ID = source.POSITION_ID AND target.SCREEN_ID = source.SCREEN_ID)
        WHEN MATCHED THEN UPDATE SET target.CAN_VIEW = :canView, target.CAN_EDIT = :canEdit
        WHEN NOT MATCHED THEN INSERT (POSITION_ID, SCREEN_ID, CAN_VIEW, CAN_EDIT)
          VALUES (:positionId, :oracleScreenId, :canView, :canEdit)
      `, {
        positionId,
        oracleScreenId,
        canView: canView ? 'Y' : 'N',
        canEdit: canEdit ? 'Y' : 'N',
      });
      const rows = await queryRows<DbRow>(connection, `
        SELECT RP.PERMISSION_ID, RP.POSITION_ID, RP.SCREEN_ID, S.SCREEN_CODE, RP.CAN_VIEW, RP.CAN_EDIT
        FROM ROLE_PERMISSION RP JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
        WHERE RP.POSITION_ID = :positionId AND RP.SCREEN_ID = :oracleScreenId
      `, { positionId, oracleScreenId });
      await connection.execute(`
        DELETE FROM WEB_HIDDEN_RECORD
        WHERE ENTITY_NAME = 'permission' AND RECORD_KEY = TO_CHAR(:permissionId) AND OWNER_ID = '*'
      `, { permissionId: Number(rows[0]?.PERMISSION_ID) });
      return rows[0];
    });
    if (!permission) throw new HttpError(500, 'บันทึกสิทธิ์ไม่สำเร็จ');
    response.status(200).json({ permission });
  }));

  router.post('/trips/batch', requireScreenEdit(pool, TRIP_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const routeId = Number(data?.route_id);
    const driverId = textField(data?.driver_id, 'พนักงานขับรถ', 10);
    const vehicleId = textField(data?.vehicle_id, 'ยานพาหนะ', 20);
    const serviceDate = data?.service_date;
    const departureTimes = data?.departure_times;
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'เส้นทางไม่ถูกต้อง');
    if (typeof serviceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
      throw new HttpError(400, 'วันที่ให้บริการไม่ถูกต้อง');
    }
    const parsedDate = new Date(`${serviceDate}T00:00:00Z`);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== serviceDate) {
      throw new HttpError(400, 'วันที่ให้บริการไม่ถูกต้อง');
    }
    if (!Array.isArray(departureTimes) || departureTimes.length < 1 || departureTimes.length > 20) {
      throw new HttpError(400, 'เลือกเวลาเดินทางตั้งแต่ 1 ถึง 20 รอบ');
    }
    const times = departureTimes.map((value) => typeof value === 'string' ? value.trim() : '');
    if (times.some((time) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      throw new HttpError(400, 'เวลาเดินทางต้องอยู่ในรูปแบบ HH:mm');
    }
    if (new Set(times).size !== times.length) throw new HttpError(400, 'มีเวลาเดินทางซ้ำกันในรายการ');

    const createdTrips = await withTransaction(pool, async (connection) => {
      const routes = await queryRows<DbRow>(connection, `
        SELECT ROUTE_ID, TOTAL_TIME FROM ROUTE WHERE ROUTE_ID = :routeId AND STATUS = 1 FOR UPDATE
      `, { routeId });
      if (!routes[0]) throw new HttpError(400, 'ไม่พบเส้นทางที่เปิดใช้งาน');
      const drivers = await queryRows<DbRow>(connection, `
        SELECT EMPLOYEE_ID FROM EMPLOYEE WHERE EMPLOYEE_ID = :driverId AND IS_ACTIVE = 'Y' FOR UPDATE
      `, { driverId });
      if (!drivers[0]) throw new HttpError(400, 'ไม่พบพนักงานขับรถที่เปิดใช้งาน');
      const vehicles = await queryRows<DbRow>(connection, `
        SELECT VEHICLE_ID FROM VEHICLE WHERE VEHICLE_ID = :vehicleId AND STATUS = 1 FOR UPDATE
      `, { vehicleId });
      if (!vehicles[0]) throw new HttpError(400, 'ไม่พบยานพาหนะที่พร้อมให้บริการ');

      const routeDuration = Math.max(1, Number(routes[0].TOTAL_TIME));
      const existingTrips = await queryRows<DbRow>(connection, `
        SELECT T.TRIP_ID, T.DRIVER_ID, T.VEHICLE_ID,
               TO_CHAR(T.DEPARTURE_AT, 'HH24:MI') AS DEPARTURE_TIME,
               NVL(R.TOTAL_TIME, 1) AS DURATION
        FROM TRIP T JOIN ROUTE R ON R.ROUTE_ID = T.ROUTE_ID
        WHERE TRUNC(T.DEPARTURE_AT) = TO_DATE(:serviceDate, 'YYYY-MM-DD')
          AND T.STATUS <> 0
          AND (T.DRIVER_ID = :driverId OR T.VEHICLE_ID = :vehicleId)
        FOR UPDATE OF T.STATUS
      `, { serviceDate, driverId, vehicleId });
      const schedule = existingTrips.map((trip) => ({
        time: String(trip.DEPARTURE_TIME),
        duration: Math.max(1, Number(trip.DURATION)),
        tripId: Number(trip.TRIP_ID),
      }));
      for (const time of [...times].sort()) {
        const [hours, minutes] = time.split(':').map(Number);
        const start = hours * 60 + minutes;
        const conflict = schedule.find((trip) => {
          const [tripHours, tripMinutes] = trip.time.split(':').map(Number);
          const otherStart = tripHours * 60 + tripMinutes;
          return start < otherStart + trip.duration && otherStart < start + routeDuration;
        });
        if (conflict) {
          throw new HttpError(409, `รอบเวลา ${time} ชนกับรอบ ${conflict.time}${conflict.tripId ? ` (#${conflict.tripId})` : ''} เนื่องจากใช้คนขับหรือรถคันเดียวกัน`);
        }
        schedule.push({ time, duration: routeDuration, tripId: 0 });
      }

      const results: { trip_id: number; route_id: number; driver_id: string; vehicle_id: string; service_date: string; departure_time: string; status: number }[] = [];
      for (const time of times) {
        const result = await connection.execute(`
          INSERT INTO TRIP (ROUTE_ID, DRIVER_ID, VEHICLE_ID, DEPARTURE_AT, STATUS)
          VALUES (:routeId, :driverId, :vehicleId, TO_TIMESTAMP(:departureAt, 'YYYY-MM-DD HH24:MI'), 1)
          RETURNING TRIP_ID INTO :tripId
        `, {
          routeId,
          driverId,
          vehicleId,
          departureAt: `${serviceDate} ${time}`,
          tripId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        });
        const tripId = Number((result.outBinds as { tripId: number[] }).tripId[0]);
        results.push({ trip_id: tripId, route_id: routeId, driver_id: driverId, vehicle_id: vehicleId, service_date: serviceDate, departure_time: time, status: 1 });
      }
      return results;
    });
    response.status(201).json({ trips: createdTrips });
  }));

  router.put('/trips/:tripId', requireScreenEdit(pool, TRIP_SCREEN), asyncHandler(async (request, response) => {
    const tripId = Number(request.params.tripId);
    const data = request.body as Record<string, unknown> | null;
    const routeId = Number(data?.route_id);
    const driverId = textField(data?.driver_id, 'พนักงานขับรถ', 10);
    const vehicleId = textField(data?.vehicle_id, 'ยานพาหนะ', 20);
    const serviceDate = data?.service_date;
    const departureTime = data?.departure_time;
    if (!Number.isSafeInteger(tripId) || tripId < 1) throw new HttpError(400, 'รหัสรอบรถไม่ถูกต้อง');
    if (!Number.isSafeInteger(routeId) || routeId < 1) throw new HttpError(400, 'เส้นทางไม่ถูกต้อง');
    if (typeof serviceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
      throw new HttpError(400, 'วันที่ให้บริการไม่ถูกต้อง');
    }
    if (typeof departureTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(departureTime)) {
      throw new HttpError(400, 'เวลาเดินทางต้องอยู่ในรูปแบบ HH:mm');
    }

    const trip = await withTransaction(pool, async (connection) => {
      const tripRows = await queryRows<DbRow>(connection, `
        SELECT TRIP_ID, ROUTE_ID, DRIVER_ID, VEHICLE_ID,
               TO_CHAR(DEPARTURE_AT, 'YYYY-MM-DD') AS SERVICE_DATE,
               TO_CHAR(DEPARTURE_AT, 'HH24:MI') AS DEPARTURE_TIME,
               STATUS
        FROM TRIP WHERE TRIP_ID = :tripId FOR UPDATE
      `, { tripId });
      if (!tripRows[0]) throw new HttpError(404, 'ไม่พบรอบรถที่ต้องการแก้ไข');
      if (![0, 1].includes(Number(tripRows[0].STATUS))) {
        throw new HttpError(409, 'ไม่สามารถแก้ไขรอบรถที่เริ่มเดินทางหรือเสร็จสิ้นแล้ว');
      }

      const routes = await queryRows<DbRow>(connection, `
        SELECT ROUTE_ID, TOTAL_TIME FROM ROUTE WHERE ROUTE_ID = :routeId AND STATUS = 1 FOR UPDATE
      `, { routeId });
      if (!routes[0]) throw new HttpError(400, 'ไม่พบเส้นทางที่เปิดใช้งาน');
      const drivers = await queryRows<DbRow>(connection, `
        SELECT EMPLOYEE_ID FROM EMPLOYEE WHERE EMPLOYEE_ID = :driverId AND IS_ACTIVE = 'Y' FOR UPDATE
      `, { driverId });
      if (!drivers[0]) throw new HttpError(400, 'ไม่พบพนักงานขับรถที่เปิดใช้งาน');
      const vehicles = await queryRows<DbRow>(connection, `
        SELECT VEHICLE_ID FROM VEHICLE WHERE VEHICLE_ID = :vehicleId AND STATUS = 1 FOR UPDATE
      `, { vehicleId });
      if (!vehicles[0]) throw new HttpError(400, 'ไม่พบยานพาหนะที่พร้อมให้บริการ');

      const routeDuration = Math.max(1, Number(routes[0].TOTAL_TIME));
      const conflictingTrips = await queryRows<DbRow>(connection, `
        SELECT T.TRIP_ID, T.DRIVER_ID, T.VEHICLE_ID,
               TO_CHAR(T.DEPARTURE_AT, 'HH24:MI') AS DEPARTURE_TIME,
               NVL(R.TOTAL_TIME, 1) AS DURATION
        FROM TRIP T JOIN ROUTE R ON R.ROUTE_ID = T.ROUTE_ID
        WHERE TRUNC(T.DEPARTURE_AT) = TO_DATE(:serviceDate, 'YYYY-MM-DD')
          AND T.TRIP_ID <> :tripId
          AND T.STATUS <> 0
          AND (T.DRIVER_ID = :driverId OR T.VEHICLE_ID = :vehicleId)
      `, { serviceDate, tripId, driverId, vehicleId });

      const [newHours, newMinutes] = departureTime.split(':').map(Number);
      const newStart = newHours * 60 + newMinutes;
      const conflict = conflictingTrips.find((row) => {
        const [tripHours, tripMinutes] = String(row.DEPARTURE_TIME).split(':').map(Number);
        const tripStart = tripHours * 60 + tripMinutes;
        const tripDuration = Math.max(1, Number(row.DURATION));
        return newStart < tripStart + tripDuration && tripStart < newStart + routeDuration;
      });
      if (conflict) {
        throw new HttpError(409, `เวลา ${departureTime} ชนกับรอบ ${String(conflict.DEPARTURE_TIME)} ของ ${String(conflict.DRIVER_ID) === driverId ? 'คนขับ' : 'ยานพาหนะ'}ที่ใช้ร่วมกัน`);
      }

      await connection.execute(`
        UPDATE TRIP
        SET ROUTE_ID = :routeId,
            DRIVER_ID = :driverId,
            VEHICLE_ID = :vehicleId,
            DEPARTURE_AT = TO_TIMESTAMP(:departureAt, 'YYYY-MM-DD HH24:MI')
        WHERE TRIP_ID = :tripId
      `, {
        routeId,
        driverId,
        vehicleId,
        departureAt: `${serviceDate} ${departureTime}`,
        tripId,
      });

      return {
        trip_id: tripId,
        route_id: routeId,
        driver_id: driverId,
        vehicle_id: vehicleId,
        service_date: serviceDate,
        departure_time: departureTime,
        status: Number(tripRows[0].STATUS),
      };
    });

    response.status(200).json({ trip });
  }));

  router.post('/positions', requireScreenEdit(pool, POSITION_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const name = textField(data?.name, 'ชื่อตำแหน่ง', 100);
    try {
      const position = await withConnection(pool, async (connection) => {
        const duplicate = await queryRows<DbRow>(connection, `SELECT 1 FROM POSITION WHERE LOWER(POSITION_NAME) = LOWER(:name)`, { name });
        if (duplicate.length) throw new HttpError(409, 'ชื่อตำแหน่งนี้มีอยู่แล้ว');
        const result = await connection.execute(`
          INSERT INTO POSITION (POSITION_NAME) VALUES (:name)
          RETURNING POSITION_ID INTO :positionId
        `, { name, positionId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }, { autoCommit: true });
        return { position_id: Number((result.outBinds as { positionId: number[] }).positionId[0]), name };
      });
      response.status(201).json({ position });
    } catch (error) {
      mapOracleError(error);
    }
  }));

  router.post('/departments', requireScreenEdit(pool, DEPARTMENT_SCREEN), asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const name = textField(data?.name, 'ชื่อฝ่าย/แผนก', 100);
    try {
      const department = await withConnection(pool, async (connection) => {
        const duplicate = await queryRows<DbRow>(connection, `SELECT 1 FROM DEPARTMENT WHERE LOWER(DEPARTMENT_NAME) = LOWER(:name)`, { name });
        if (duplicate.length) throw new HttpError(409, 'ชื่อฝ่าย/แผนกนี้มีอยู่แล้ว');
        const result = await connection.execute(`
          INSERT INTO DEPARTMENT (DEPARTMENT_NAME) VALUES (:name)
          RETURNING DEPARTMENT_ID INTO :departmentId
        `, { name, departmentId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }, { autoCommit: true });
        return { department_id: Number((result.outBinds as { departmentId: number[] }).departmentId[0]), name };
      });
      response.status(201).json({ department });
    } catch (error) {
      mapOracleError(error);
    }
  }));

  router.put('/positions/:positionId', requireScreenEdit(pool, POSITION_SCREEN), asyncHandler(async (request, response) => {
    const positionId = Number(request.params.positionId);
    const name = textField((request.body as Record<string, unknown> | null)?.name, 'ชื่อตำแหน่ง', 100);
    if (!Number.isSafeInteger(positionId) || positionId < 1) throw new HttpError(400, 'รหัสตำแหน่งไม่ถูกต้อง');
    const position = await withConnection(pool, async (connection) => {
      const result = await connection.execute(`UPDATE POSITION SET POSITION_NAME = :name WHERE POSITION_ID = :positionId`, { name, positionId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบตำแหน่งที่ต้องการแก้ไข');
      return { position_id: positionId, name };
    });
    response.status(200).json({ position });
  }));

  router.put('/departments/:departmentId', requireScreenEdit(pool, DEPARTMENT_SCREEN), asyncHandler(async (request, response) => {
    const departmentId = Number(request.params.departmentId);
    const name = textField((request.body as Record<string, unknown> | null)?.name, 'ชื่อฝ่าย/แผนก', 100);
    if (!Number.isSafeInteger(departmentId) || departmentId < 1) throw new HttpError(400, 'รหัสฝ่าย/แผนกไม่ถูกต้อง');
    const department = await withConnection(pool, async (connection) => {
      const result = await connection.execute(`UPDATE DEPARTMENT SET DEPARTMENT_NAME = :name WHERE DEPARTMENT_ID = :departmentId`, { name, departmentId });
      if (!result.rowsAffected) throw new HttpError(404, 'ไม่พบฝ่าย/แผนกที่ต้องการแก้ไข');
      return { department_id: departmentId, name };
    });
    response.status(200).json({ department });
  }));

  router.post('/visibility/hide', asyncHandler(async (request, response) => {
    const data = request.body as Record<string, unknown> | null;
    const entity = data?.entity;
    const recordKey = textField(data?.record_key, 'รหัสข้อมูล', 100);
    const entitySettings = {
      employee: { screen: EMPLOYEE_SCREEN, table: 'EMPLOYEE', key: 'EMPLOYEE_ID' },
      position: { screen: POSITION_SCREEN, table: 'POSITION', key: 'POSITION_ID' },
      department: { screen: DEPARTMENT_SCREEN, table: 'DEPARTMENT', key: 'DEPARTMENT_ID' },
      permission: { screen: RBAC_SCREEN, table: 'ROLE_PERMISSION', key: 'PERMISSION_ID' },
    } as const;
    if (typeof entity !== 'string' || !Object.prototype.hasOwnProperty.call(entitySettings, entity)) throw new HttpError(400, 'ชนิดข้อมูลที่ต้องการซ่อนไม่ถูกต้อง');
    const settings = entitySettings[entity as keyof typeof entitySettings];
    const actor = sessionFrom(response);
    const allowed = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT 1 AS ALLOWED
        FROM ROLE_PERMISSION RP JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
        WHERE RP.POSITION_ID = :positionId AND S.SCREEN_CODE = :screenCode AND RP.CAN_EDIT = 'Y'
      `, { positionId: Number(actor.employeePositionId), screenCode: settings.screen });
      return rows.length > 0;
    });
    if (!allowed) throw new HttpError(403, 'Edit permission is not assigned for this master data.');

    await withTransaction(pool, async (connection) => {
      const recordId = entity === 'employee' ? recordKey : Number(recordKey);
      const row = await queryRows<DbRow>(connection, `SELECT ${settings.key} AS RECORD_ID FROM ${settings.table} WHERE ${settings.key} = :recordId FOR UPDATE`, { recordId });
      if (!row[0]) throw new HttpError(404, 'ไม่พบข้อมูลที่ต้องการซ่อน');
      if (entity === 'position') {
        const assigned = await queryRows<DbRow>(connection, `SELECT 1 FROM EMPLOYEE WHERE POSITION_ID = :recordId AND IS_ACTIVE = 'Y'`, { recordId });
        if (assigned.length) throw new HttpError(409, 'ย้ายพนักงานออกจากตำแหน่งนี้ก่อนซ่อน');
      }
      if (entity === 'department') {
        const assigned = await queryRows<DbRow>(connection, `SELECT 1 FROM EMPLOYEE WHERE DEPARTMENT_ID = :recordId AND IS_ACTIVE = 'Y'`, { recordId });
        if (assigned.length) throw new HttpError(409, 'ย้ายพนักงานออกจากฝ่ายนี้ก่อนซ่อน');
      }
      await connection.execute(`
        MERGE INTO WEB_HIDDEN_RECORD target
        USING (SELECT :entity ENTITY_NAME, :recordKey RECORD_KEY, '*' OWNER_ID FROM dual) source
        ON (target.ENTITY_NAME = source.ENTITY_NAME AND target.RECORD_KEY = source.RECORD_KEY AND target.OWNER_ID = source.OWNER_ID)
        WHEN NOT MATCHED THEN INSERT (ENTITY_NAME, RECORD_KEY, OWNER_ID)
          VALUES (source.ENTITY_NAME, source.RECORD_KEY, source.OWNER_ID)
      `, { entity, recordKey });
    });
    response.status(200).json({ entity, record_key: recordKey, hidden: true });
  }));

  router.post('/trips/:tripId/status', requireScreenEdit(pool, TRIP_SCREEN), asyncHandler(async (request, response) => {
    const tripId = Number(request.params.tripId);
    const status = Number((request.body as Record<string, unknown> | null)?.status);
    if (!Number.isSafeInteger(tripId) || tripId < 1 || ![0, 1].includes(status)) {
      throw new HttpError(400, 'รอบรถหรือสถานะไม่ถูกต้อง');
    }
    await withTransaction(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `SELECT STATUS FROM TRIP WHERE TRIP_ID = :tripId FOR UPDATE`, { tripId });
      if (!rows[0]) throw new HttpError(404, 'ไม่พบรอบรถ');
      if (![0, 1].includes(Number(rows[0].STATUS))) throw new HttpError(409, 'ไม่สามารถเปลี่ยนสถานะรอบที่เริ่มเดินทางหรือเสร็จสิ้นแล้ว');
      await connection.execute(`UPDATE TRIP SET STATUS = :status WHERE TRIP_ID = :tripId`, { status, tripId });
    });
    response.status(200).json({ trip_id: tripId, status });
  }));

  return router;
}
