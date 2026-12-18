import { Router, RequestHandler } from 'express';
import oracledb from 'oracledb';
import { withConnection, withTransaction, queryRows, DbRow } from '../db/query';
import { asyncHandler, HttpError } from '../http/errors';
import { requireAuth, sessionFrom } from '../middleware/requireAuth';

const DRIVER_SCREEN_CODE = '8820';
// คนขับเริ่มรอบได้ตราบใดที่รถยังไม่ออกเดินทาง เกณฑ์ 20 นาทีเป็นกฎของฝั่งผู้โดยสาร
// (ห้ามจองใกล้เวลาออก) ถ้านำมาใช้กับคนขับจะเกิดเขตตายช่วงก่อนเวลาออกเดินทาง
// เพราะรอบนั้นจะหายจากหน้าจอและกดเริ่มไม่ได้ในขณะเดียวกัน
const DRIVER_DEPARTURE_GRACE_MINUTES = 0;

function positiveId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Invalid identifier');
  return id;
}

function requireScreenPermission(pool: oracledb.Pool, canEdit: boolean): RequestHandler {
  return asyncHandler(async (_request, response, next) => {
    const session = sessionFrom(response);
    const allowed = await withConnection(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT 1 AS ALLOWED
        FROM EMPLOYEE E
        JOIN ROLE_PERMISSION RP ON RP.POSITION_ID = E.POSITION_ID
        JOIN SCREEN S ON S.SCREEN_ID = RP.SCREEN_ID
        WHERE E.EMPLOYEE_ID = :employeeId
          AND E.IS_ACTIVE = 'Y'
          AND S.SCREEN_CODE = :screenCode
          AND RP.CAN_VIEW = 'Y'
          ${canEdit ? "AND RP.CAN_EDIT = 'Y'" : ''}
      `, { employeeId: String(session.userId), screenCode: DRIVER_SCREEN_CODE });
      return rows.length > 0;
    });
    if (!allowed) throw new HttpError(403, 'Driver screen permission is not assigned');
    next();
  });
}

function dateFilter(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, 'serviceDate must use YYYY-MM-DD');
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'serviceDate must be a valid date');
  }
  return value;
}

async function lockAssignedTrip(
  connection: oracledb.Connection,
  tripId: number,
  employeeId: string,
): Promise<DbRow> {
  const rows = await queryRows<DbRow>(connection, `
    SELECT TRIP_ID, ROUTE_ID, DRIVER_ID, STATUS
    FROM TRIP
    WHERE TRIP_ID = :tripId AND DRIVER_ID = :employeeId
    FOR UPDATE
  `, { tripId, employeeId });
  if (!rows[0]) throw new HttpError(404, 'Assigned trip not found');
  return rows[0];
}

// ตรวจว่ารถยังไม่ออกเดินทางแล้ว โดยวัดจากเวลาที่รถออกจากจุดจอดแรกของเส้นทาง
async function requireStartableDeparture(connection: oracledb.Connection, trip: DbRow): Promise<void> {
  const rows = await queryRows<DbRow>(connection, `
    SELECT T.DEPARTURE_AT
           + NUMTODSINTERVAL(
               (SELECT NVL(SUM(RS.MINUTES_FROM_PREV), 0)
                FROM ROUTE_STOP RS
                WHERE RS.ROUTE_ID = T.ROUTE_ID
                  AND RS.STOP_ORDER <= (SELECT MIN(F.STOP_ORDER) FROM ROUTE_STOP F WHERE F.ROUTE_ID = T.ROUTE_ID)
               ), 'MINUTE'
             ) AS FIRST_STOP_AT
    FROM TRIP T
    WHERE T.TRIP_ID = :tripId
  `, { tripId: Number(trip.TRIP_ID) });
  const firstStopAt = rows[0]?.FIRST_STOP_AT;
  if (!(firstStopAt instanceof Date)) throw new HttpError(409, 'ไม่พบข้อมูลเวลาออกเดินทางของรอบรถนี้');
  const minutesLeft = (firstStopAt.getTime() - Date.now()) / 60000;
  if (minutesLeft >= DRIVER_DEPARTURE_GRACE_MINUTES) return;
  throw new HttpError(
    409,
    'รอบรถนี้ออกเดินทางไปแล้ว กรุณาติดต่อผู้ดูแลระบบเพื่อปรับสถานะของรอบ',
  );
}

export function createDriverRouter(pool: oracledb.Pool): Router {
  const router = Router();
  router.use(requireAuth('driver'));

  router.get('/me', asyncHandler(async (_request, response) => {
    const employeeId = String(sessionFrom(response).userId);
    const rows = await withConnection(pool, (connection) => queryRows<DbRow>(connection, `
      SELECT EMPLOYEE_ID, FULL_NAME, USERNAME, PHONE, EMAIL, DEPARTMENT_ID, POSITION_ID
      FROM EMPLOYEE
      WHERE EMPLOYEE_ID = :employeeId AND IS_ACTIVE = 'Y'
    `, { employeeId }));
    if (!rows[0]) throw new HttpError(404, 'ไม่พบข้อมูลพนักงานขับรถ');
    response.status(200).json({ driver: rows[0] });
  }));

  router.get('/trips', requireScreenPermission(pool, false), asyncHandler(async (request, response) => {
    const employeeId = String(sessionFrom(response).userId);
    const serviceDate = dateFilter(request.query.serviceDate);
    const trips = await withConnection(pool, (connection) => queryRows(connection, `
      SELECT T.TRIP_ID,
             T.ROUTE_ID,
             T.DRIVER_ID,
             T.VEHICLE_ID,
             TO_CHAR(T.DEPARTURE_AT, 'YYYY-MM-DD') AS SERVICE_DATE,
             TO_CHAR(T.DEPARTURE_AT, 'HH24:MI') AS DEPARTURE_TIME,
             T.STATUS,
             R.NAME AS ROUTE_NAME,
             V.LICENSE_PLATE,
             V.CAPACITY,
             VT.NAME AS VEHICLE_TYPE,
             (SELECT NVL(SUM(BD.SEAT_COUNT), 0) FROM BOOKING_DETAIL BD
              WHERE BD.TRIP_ID = T.TRIP_ID AND BD.STATUS_CODE <> 0) AS BOOKED_SEATS
      FROM TRIP T
      JOIN ROUTE R ON R.ROUTE_ID = T.ROUTE_ID
      JOIN VEHICLE V ON V.VEHICLE_ID = T.VEHICLE_ID
      JOIN VEHICLE_TYPE VT ON VT.VEHICLE_TYPE_ID = V.VEHICLE_TYPE_ID
      WHERE T.DRIVER_ID = :employeeId
        AND (:serviceDate IS NULL OR TRUNC(T.DEPARTURE_AT) = TO_DATE(:serviceDate, 'YYYY-MM-DD'))
      ORDER BY T.DEPARTURE_AT
    `, { employeeId, serviceDate }));
    response.status(200).json({ trips });
  }));

  router.get('/trips/:tripId/passengers', requireScreenPermission(pool, false), asyncHandler(async (request, response) => {
    const tripId = positiveId(request.params.tripId);
    const employeeId = String(sessionFrom(response).userId);
    const data = await withConnection(pool, async (connection) => {
      const trips = await queryRows<DbRow>(connection, `
        SELECT T.TRIP_ID, T.ROUTE_ID, T.STATUS, R.NAME AS ROUTE_NAME
        FROM TRIP T JOIN ROUTE R ON R.ROUTE_ID = T.ROUTE_ID
        WHERE T.TRIP_ID = :tripId AND T.DRIVER_ID = :employeeId
      `, { tripId, employeeId });
      if (!trips[0]) throw new HttpError(404, 'Assigned trip not found');

      const stopRows = await queryRows<DbRow>(connection, `
        SELECT RS.ROUTE_STOP_ID, RS.STOP_ID, RS.STOP_ORDER,
               S.NAME AS STOP_NAME, RS.MINUTES_FROM_PREV
        FROM ROUTE_STOP RS JOIN STOP S ON S.STOP_ID = RS.STOP_ID
        WHERE RS.ROUTE_ID = :routeId
        ORDER BY RS.STOP_ORDER
      `, { routeId: Number(trips[0].ROUTE_ID) });
      const passengerRows = await queryRows<DbRow>(connection, `
        SELECT BD.DETAIL_ID, BD.BOOKING_ID, B.BOOKING_CODE,
               BD.TRIP_ID, BD.SEAT_COUNT, BD.PICKUP_ROUTE_STOP_ID,
               BD.DROPOFF_ROUTE_STOP_ID, BD.STATUS_CODE,
               BD.CHECKED_IN_AT, BD.ALIGHTED_AT, BD.ALIGHTED_ROUTE_STOP_ID,
               U.USER_ID, U.NAME AS PASSENGER_NAME,
               U.USERNAME AS PASSENGER_USERNAME
        FROM BOOKING_DETAIL BD
        JOIN BOOKING B ON B.BOOKING_ID = BD.BOOKING_ID
        JOIN SYSTEM_USER U ON U.USER_ID = B.USER_ID
        WHERE BD.TRIP_ID = :tripId AND BD.STATUS_CODE <> 0
        ORDER BY BD.PICKUP_ROUTE_STOP_ID, BD.DETAIL_ID
      `, { tripId });

      const passengers = passengerRows.map((row) => ({
        detail_id: Number(row.DETAIL_ID),
        booking_id: Number(row.BOOKING_ID),
        booking_code: String(row.BOOKING_CODE),
        trip_id: Number(row.TRIP_ID),
        passenger_id: Number(row.USER_ID),
        passenger_name: String(row.PASSENGER_NAME),
        passenger_username: String(row.PASSENGER_USERNAME),
        seat_count: Number(row.SEAT_COUNT),
        pickup_route_stop_id: Number(row.PICKUP_ROUTE_STOP_ID),
        dropoff_route_stop_id: Number(row.DROPOFF_ROUTE_STOP_ID),
        status_code: Number(row.STATUS_CODE),
        checked_in_at: row.CHECKED_IN_AT ?? null,
        alighted_at: row.ALIGHTED_AT ?? null,
        alighted_route_stop_id: row.ALIGHTED_ROUTE_STOP_ID == null ? null : Number(row.ALIGHTED_ROUTE_STOP_ID),
      }));
      const validPassenger = (p: (typeof passengers)[number]) => [1, 2, 3].includes(p.status_code);
      const stops = stopRows.map((row) => {
        const routeStopId = Number(row.ROUTE_STOP_ID);
        const boarding = passengers.filter((p) => p.pickup_route_stop_id === routeStopId && validPassenger(p));
        const alighting = passengers.filter((p) => p.dropoff_route_stop_id === routeStopId && validPassenger(p));
        return {
          route_stop_id: routeStopId,
          stop_id: Number(row.STOP_ID),
          stop_name: String(row.STOP_NAME),
          stop_order: Number(row.STOP_ORDER),
          scheduled_boardings: boarding.reduce((sum, passenger) => sum + passenger.seat_count, 0),
          checked_in_boardings: boarding.filter((p) => [2, 3].includes(p.status_code)).reduce((sum, passenger) => sum + passenger.seat_count, 0),
          scheduled_alightings: alighting.reduce((sum, passenger) => sum + passenger.seat_count, 0),
          passengers_boarding: boarding,
          passengers_alighting: alighting,
        };
      });
      return {
        trip: {
          trip_id: Number(trips[0].TRIP_ID),
          route_id: Number(trips[0].ROUTE_ID),
          route_name: String(trips[0].ROUTE_NAME),
          status: Number(trips[0].STATUS),
        },
        passengers,
        stops,
      };
    });
    response.status(200).json(data);
  }));

  router.post('/trips/:tripId/start', requireScreenPermission(pool, true), asyncHandler(async (request, response) => {
    const tripId = positiveId(request.params.tripId);
    const employeeId = String(sessionFrom(response).userId);
    await withTransaction(pool, async (connection) => {
      const trip = await lockAssignedTrip(connection, tripId, employeeId);
      if (Number(trip.STATUS) !== 1) throw new HttpError(409, 'Only an open trip can be started');
      await requireStartableDeparture(connection, trip);
      await connection.execute(`
        UPDATE TRIP SET STATUS = 2, ACTUAL_STARTED_AT = SYSTIMESTAMP
        WHERE TRIP_ID = :tripId AND DRIVER_ID = :employeeId AND STATUS = 1
      `, { tripId, employeeId });
    });
    response.status(200).json({ trip_id: tripId, status: 2 });
  }));

  router.post('/trips/:tripId/check-in', requireScreenPermission(pool, true), asyncHandler(async (request, response) => {
    const tripId = positiveId(request.params.tripId);
    const employeeId = String(sessionFrom(response).userId);
    const body = typeof request.body === 'object' && request.body !== null
      ? request.body as Record<string, unknown>
      : {};
    const qrPayload = typeof body.qr_payload === 'string' ? body.qr_payload.trim() : '';
    if (!qrPayload || qrPayload.length > 50) throw new HttpError(400, 'qr_payload is required');
    // บังคับระบุป้ายปัจจุบันที่รถจอดอยู่ — เช็กอินได้เฉพาะตั๋วที่จองขึ้นป้ายนี้เท่านั้น
    const rawStopId = body.route_stop_id ?? body.routeStopId ?? body.pickup_route_stop_id;
    const routeStopId = Number(rawStopId);
    if (!Number.isSafeInteger(routeStopId) || routeStopId <= 0) {
      throw new HttpError(400, 'route_stop_id is required: select the current stop before check-in');
    }

    const result = await withTransaction(pool, async (connection) => {
      const trip = await lockAssignedTrip(connection, tripId, employeeId);
      if (Number(trip.STATUS) !== 2) throw new HttpError(409, 'Check-in is only available for a running trip');
      // ป้ายที่ส่งมาต้องอยู่บนเส้นทางของรอบนี้ (กันส่งป้ายของเส้นทางอื่น)
      const stops = await queryRows<DbRow>(connection, `
        SELECT ROUTE_STOP_ID FROM ROUTE_STOP
        WHERE ROUTE_ID = :routeId AND ROUTE_STOP_ID = :routeStopId
      `, { routeId: Number(trip.ROUTE_ID), routeStopId });
      if (!stops[0]) throw new HttpError(400, 'route_stop_id does not belong to this route');
      const details = await queryRows<DbRow>(connection, `
        SELECT BD.DETAIL_ID, BD.SEAT_COUNT, B.BOOKING_ID, B.BOOKING_CODE,
               U.NAME AS PASSENGER_NAME
        FROM BOOKING B
        JOIN BOOKING_DETAIL BD ON BD.BOOKING_ID = B.BOOKING_ID
        JOIN SYSTEM_USER U ON U.USER_ID = B.USER_ID
        WHERE B.BOOKING_CODE = :bookingCode
          AND BD.TRIP_ID = :tripId
          AND BD.PICKUP_ROUTE_STOP_ID = :routeStopId
          AND BD.STATUS_CODE = 1
        FOR UPDATE OF BD.STATUS_CODE
      `, { bookingCode: qrPayload, tripId, routeStopId });
      if (details.length === 0) {
        throw new HttpError(409, 'QR booking does not match this stop on this trip or is no longer valid');
      }
      await connection.execute(`
        UPDATE BOOKING_DETAIL
        SET STATUS_CODE = 2,
            CHECKED_IN_AT = SYSTIMESTAMP,
            CHECKED_IN_BY_EMPLOYEE_ID = :employeeId
        WHERE TRIP_ID = :tripId
          AND STATUS_CODE = 1
          AND BOOKING_ID = :bookingId
      `, { employeeId, tripId, bookingId: Number(details[0].BOOKING_ID) });
      return {
        booking_id: Number(details[0].BOOKING_ID),
        booking_code: String(details[0].BOOKING_CODE),
        passenger_name: String(details[0].PASSENGER_NAME),
        checked_in_count: details.reduce((sum, row) => sum + Number(row.SEAT_COUNT), 0),
      };
    });
    response.status(200).json({ status: 'checked_in', trip_id: tripId, ...result });
  }));

  // ข้อสรุป: 1 ใบจองลงพร้อมกันทั้งกลุ่ม — ไม่ต้องทำปุ่มรายที่นั่ง (overkill)
  // และไม่ต้องทำปุ่มรายจุด (หยาบเกินไปจนข้อมูลผิดได้)
  // สิ่งที่ต้องมีต่อ 1 แถวฝั่ง “ลงรถ”: ปุ่มเดียวต่อ 1 ใบจอง + เก็บเวลาลง + จุดที่ลงไว้ที่จอง
  // ตัวอย่าง: สมชาย · #77 · 4 ที่นั่ง [ยืนยันลงแล้ว] ↓ กดแล้ว / ลงแล้ว ✓ (21:47)
  router.post('/trips/:tripId/alight', requireScreenPermission(pool, true), asyncHandler(async (request, response) => {
    const tripId = positiveId(request.params.tripId);
    const employeeId = String(sessionFrom(response).userId);
    const body = typeof request.body === 'object' && request.body !== null
      ? request.body as Record<string, unknown>
      : {};
    const rawBookingId = body.booking_id ?? body.bookingId;
    const bookingId = Number(rawBookingId);
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) throw new HttpError(400, 'booking_id must be a positive integer');
    const rawStopId = body.route_stop_id ?? body.routeStopId ?? body.alighted_route_stop_id;
    const routeStopId = rawStopId === undefined || rawStopId === null || rawStopId === ''
      ? null
      : Number(rawStopId);
    if (routeStopId !== null && (!Number.isSafeInteger(routeStopId) || routeStopId <= 0)) {
      throw new HttpError(400, 'route_stop_id must be a positive integer');
    }

    const result = await withTransaction(pool, async (connection) => {
      const trip = await lockAssignedTrip(connection, tripId, employeeId);
      if (Number(trip.STATUS) !== 2) throw new HttpError(409, 'Alighting is only available for a running trip');

      const details = await queryRows<DbRow>(connection, `
        SELECT BD.DETAIL_ID, BD.SEAT_COUNT, BD.ROUTE_ID, BD.DROPOFF_ROUTE_STOP_ID,
               BD.STATUS_CODE, BD.ALIGHTED_AT, BD.ALIGHTED_ROUTE_STOP_ID,
               B.BOOKING_CODE, U.NAME AS PASSENGER_NAME
        FROM BOOKING_DETAIL BD
        JOIN BOOKING B ON B.BOOKING_ID = BD.BOOKING_ID
        JOIN SYSTEM_USER U ON U.USER_ID = B.USER_ID
        WHERE BD.BOOKING_ID = :bookingId AND BD.TRIP_ID = :tripId
        FOR UPDATE OF BD.ALIGHTED_AT
      `, { bookingId, tripId });
      if (details.length === 0) throw new HttpError(404, 'Booking does not belong to this trip');
      // ใบนี้ต้องขึ้นรถมาแล้วทั้งใบ (กันกดลงก่อนขึ้น) และยังไม่เคยกดลงมาก่อน (กันกดเบิ้ล)
      if (details.some((row) => Number(row.STATUS_CODE) !== 2)) {
        throw new HttpError(409, 'Booking must be checked in before alighting');
      }
      if (details.some((row) => row.ALIGHTED_AT != null)) {
        throw new HttpError(409, 'Booking already alighted');
      }

      const routeId = Number(details[0].ROUTE_ID);
      let alightedRouteStopId: number | null = null;
      if (routeStopId !== null) {
        const stops = await queryRows<DbRow>(connection, `
          SELECT ROUTE_STOP_ID, STOP_ORDER FROM ROUTE_STOP
          WHERE ROUTE_ID = :routeId AND ROUTE_STOP_ID = :routeStopId
        `, { routeId, routeStopId });
        if (!stops[0]) throw new HttpError(400, 'route_stop_id does not belong to this route');
        alightedRouteStopId = routeStopId;
      } else {
        // ถ้าไม่ตรงที่จอง — ใช้จุดลงที่จองไว้เป็นค่าเริ่มต้น จะได้ไม่ต้องทำปุ่มรายจุด
        alightedRouteStopId = Number(details[0].DROPOFF_ROUTE_STOP_ID);
      }

      // ล็อกตามลำดับป้าย: ห้ามลงก่อนถึงป้ายลง (กันกดลงตั้งแต่ต้นทาง)
      // อนุญาตให้ลงที่ป้ายลงพอดีหรือเลยไปแล้ว (เผื่อรถเลยป้าย/ลงช้า) แต่ห้ามลงย้อนป้าย
      const orders = await queryRows<DbRow>(connection, `
        SELECT RS.ROUTE_STOP_ID, RS.STOP_ORDER
        FROM ROUTE_STOP RS
        WHERE RS.ROUTE_ID = :routeId AND RS.ROUTE_STOP_ID IN (:alightRs, :dropRs)
      `, { routeId, alightRs: alightedRouteStopId, dropRs: Number(details[0].DROPOFF_ROUTE_STOP_ID) });
      const alightOrder = Number(orders.find((r) => Number(r.ROUTE_STOP_ID) === alightedRouteStopId)?.STOP_ORDER);
      const dropOrder = Number(orders.find((r) => Number(r.ROUTE_STOP_ID) === Number(details[0].DROPOFF_ROUTE_STOP_ID))?.STOP_ORDER);
      if (!Number.isSafeInteger(alightOrder) || !Number.isSafeInteger(dropOrder) || alightOrder < dropOrder) {
        throw new HttpError(409, 'Bus has not reached the drop-off stop yet');
      }

      await connection.execute(`
        UPDATE BOOKING_DETAIL
        SET ALIGHTED_AT = SYSTIMESTAMP,
            ALIGHTED_ROUTE_STOP_ID = :routeStopId
        WHERE BOOKING_ID = :bookingId AND TRIP_ID = :tripId AND STATUS_CODE = 2
      `, { bookingId, tripId, routeStopId: alightedRouteStopId });

      const stamped = await queryRows<DbRow>(connection, `
        SELECT MAX(ALIGHTED_AT) AS ALIGHTED_AT FROM BOOKING_DETAIL
        WHERE BOOKING_ID = :bookingId AND TRIP_ID = :tripId
      `, { bookingId, tripId });
      return {
        booking_id: bookingId,
        booking_code: String(details[0].BOOKING_CODE),
        passenger_name: String(details[0].PASSENGER_NAME),
        alighted_count: details.reduce((sum, row) => sum + Number(row.SEAT_COUNT), 0),
        alighted_route_stop_id: alightedRouteStopId,
        alighted_at: stamped[0]?.ALIGHTED_AT ?? null,
      };
    });
    response.status(200).json({ status: 'alighted', trip_id: tripId, ...result });
  }));

  router.post('/trips/:tripId/finish', requireScreenPermission(pool, true), asyncHandler(async (request, response) => {
    const tripId = positiveId(request.params.tripId);
    const employeeId = String(sessionFrom(response).userId);
    const summary = await withTransaction(pool, async (connection) => {
      const trip = await lockAssignedTrip(connection, tripId, employeeId);
      if (Number(trip.STATUS) !== 2) throw new HttpError(409, 'Only a running trip can be finished');
      await connection.execute(`
        UPDATE BOOKING_DETAIL SET STATUS_CODE = 3
        WHERE TRIP_ID = :tripId AND STATUS_CODE = 2
      `, { tripId });
      await connection.execute(`
        UPDATE BOOKING_DETAIL SET STATUS_CODE = 4
        WHERE TRIP_ID = :tripId AND STATUS_CODE = 1
      `, { tripId });
      await connection.execute(`
        UPDATE TRIP SET STATUS = 3, ACTUAL_FINISHED_AT = SYSTIMESTAMP
        WHERE TRIP_ID = :tripId AND DRIVER_ID = :employeeId AND STATUS = 2
      `, { tripId, employeeId });

      const counts = await queryRows<DbRow>(connection, `
        SELECT SUM(CASE WHEN STATUS_CODE = 3 THEN SEAT_COUNT ELSE 0 END) AS BOARDED_COUNT,
               SUM(CASE WHEN STATUS_CODE = 4 THEN SEAT_COUNT ELSE 0 END) AS NO_SHOW_COUNT,
               SUM(CASE WHEN STATUS_CODE = 3 AND ALIGHTED_AT IS NOT NULL THEN SEAT_COUNT ELSE 0 END) AS ALIGHTED_COUNT,
               SUM(CASE WHEN STATUS_CODE = 3 AND ALIGHTED_AT IS NULL THEN SEAT_COUNT ELSE 0 END) AS NOT_ALIGHTED_COUNT
        FROM BOOKING_DETAIL
        WHERE TRIP_ID = :tripId
      `, { tripId });
      const noShows = await queryRows<DbRow>(connection, `
        SELECT BD.BOOKING_ID, B.USER_ID, U.NAME AS PASSENGER_NAME, BD.SEAT_COUNT, B.BOOKING_CODE
        FROM BOOKING_DETAIL BD
        JOIN BOOKING B ON B.BOOKING_ID = BD.BOOKING_ID
        JOIN SYSTEM_USER U ON U.USER_ID = B.USER_ID
        WHERE BD.TRIP_ID = :tripId AND BD.STATUS_CODE = 4
        ORDER BY U.NAME, B.BOOKING_CODE
      `, { tripId });
      const notAlighted = await queryRows<DbRow>(connection, `
        SELECT BD.BOOKING_ID, B.USER_ID, U.NAME AS PASSENGER_NAME, BD.SEAT_COUNT, B.BOOKING_CODE
        FROM BOOKING_DETAIL BD
        JOIN BOOKING B ON B.BOOKING_ID = BD.BOOKING_ID
        JOIN SYSTEM_USER U ON U.USER_ID = B.USER_ID
        WHERE BD.TRIP_ID = :tripId AND BD.STATUS_CODE = 3 AND BD.ALIGHTED_AT IS NULL
        ORDER BY U.NAME, B.BOOKING_CODE
      `, { tripId });
      return {
        boarded_count: Number(counts[0]?.BOARDED_COUNT ?? 0),
        no_show_count: Number(counts[0]?.NO_SHOW_COUNT ?? 0),
        alighted_count: Number(counts[0]?.ALIGHTED_COUNT ?? 0),
        not_alighted_count: Number(counts[0]?.NOT_ALIGHTED_COUNT ?? 0),
        no_shows: noShows,
        not_alighted: notAlighted,
      };
    });
    response.status(200).json({ trip_id: tripId, status: 3, summary });
  }));

  return router;
}
