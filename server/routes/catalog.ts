import { Router } from 'express';
import oracledb from 'oracledb';
import { withConnection, queryRows, DbRow } from '../db/query';
import { asyncHandler, HttpError } from '../http/errors';

function positiveId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Invalid identifier');
  return id;
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function createCatalogRouter(pool: oracledb.Pool): Router {
  const router = Router();

  router.get('/routes', asyncHandler(async (_request, response) => {
    const routes = await withConnection(pool, (connection) => queryRows(connection, `
      SELECT R.ROUTE_ID,
             R.NAME,
             R.STATUS,
             R.TOTAL_TIME,
             COUNT(RS.ROUTE_STOP_ID) AS STOP_COUNT
      FROM ROUTE R
      LEFT JOIN ROUTE_STOP RS ON RS.ROUTE_ID = R.ROUTE_ID
      WHERE R.STATUS = 1
      GROUP BY R.ROUTE_ID, R.NAME, R.STATUS, R.TOTAL_TIME
      ORDER BY R.ROUTE_ID
    `));
    response.status(200).json({ routes });
  }));

  router.get('/routes/:routeId/stops', asyncHandler(async (request, response) => {
    const routeId = positiveId(request.params.routeId);
    const stops = await withConnection(pool, (connection) => queryRows(connection, `
      SELECT RS.ROUTE_STOP_ID,
             RS.ROUTE_ID,
             RS.STOP_ID,
             RS.STOP_ORDER,
             RS.MINUTES_FROM_PREV,
             S.NAME AS STOP_NAME,
             S.DESCRIPTION,
             S.STATUS AS STOP_STATUS
      FROM ROUTE_STOP RS
      JOIN ROUTE R ON R.ROUTE_ID = RS.ROUTE_ID
      JOIN STOP S ON S.STOP_ID = RS.STOP_ID
      WHERE RS.ROUTE_ID = :routeId
        AND R.STATUS = 1
        AND S.STATUS = 1
      ORDER BY RS.STOP_ORDER
    `, { routeId }));
    response.status(200).json({ stops });
  }));

  router.get('/trips', asyncHandler(async (request, response) => {
    const routeId = request.query.routeId === undefined
      ? null
      : positiveId(String(request.query.routeId));
    const pickupRouteStopId = request.query.pickupRouteStopId === undefined
      ? null
      : positiveId(String(request.query.pickupRouteStopId));
    const dropoffRouteStopId = request.query.dropoffRouteStopId === undefined
      ? null
      : positiveId(String(request.query.dropoffRouteStopId));
    const serviceDate = request.query.serviceDate === undefined
      ? null
      : String(request.query.serviceDate);
    if (serviceDate !== null && !validDate(serviceDate)) {
      throw new HttpError(400, 'serviceDate must use YYYY-MM-DD');
    }

    const trips = await withConnection(pool, async (connection) => {
      // แปลงช่วงที่จะจองเป็น STOP_ORDER ก่อน เพื่อใช้เช็คช่วงซ้อนใน SQL
      let newPickupOrder: number | null = null;
      let newDropOrder: number | null = null;
      if (pickupRouteStopId !== null && dropoffRouteStopId !== null) {
        const orders = await queryRows<DbRow>(connection, `
          SELECT ROUTE_STOP_ID, ROUTE_ID, STOP_ORDER FROM ROUTE_STOP
          WHERE ROUTE_STOP_ID IN (:pickupRs, :dropRs)
        `, { pickupRs: pickupRouteStopId, dropRs: dropoffRouteStopId });
        const pick = orders.find((r) => Number(r.ROUTE_STOP_ID) === pickupRouteStopId);
        const drop = orders.find((r) => Number(r.ROUTE_STOP_ID) === dropoffRouteStopId);
        if (pick && drop && Number(pick.ROUTE_ID) === Number(drop.ROUTE_ID)) {
          newPickupOrder = Number(pick.STOP_ORDER);
          newDropOrder = Number(drop.STOP_ORDER);
        }
      }
      return queryRows(connection, `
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
             -- ที่นั่งว่างแบบช่วงซ้อน: นับเฉพาะ booking ที่ช่วงทับกับช่วงที่จะจอง
             -- เงื่อนไขซ้อน: PICKUP_ORDER < ขอบบนใหม่ AND DROPOFF_ORDER > ขอบล่างใหม่
             -- ถ้าไม่ส่งช่วงมา (null) ใช้สูตรเดิมทั้งทริปเพื่อไม่พัง client เก่า
             (SELECT NVL(SUM(BD.SEAT_COUNT), 0) FROM BOOKING_DETAIL BD
               JOIN ROUTE_STOP PICK_RS ON PICK_RS.ROUTE_ID = BD.ROUTE_ID AND PICK_RS.ROUTE_STOP_ID = BD.PICKUP_ROUTE_STOP_ID
               JOIN ROUTE_STOP DROP_RS ON DROP_RS.ROUTE_ID = BD.ROUTE_ID AND DROP_RS.ROUTE_STOP_ID = BD.DROPOFF_ROUTE_STOP_ID
               WHERE BD.TRIP_ID = T.TRIP_ID AND BD.STATUS_CODE <> 0
                 AND (:newPickupOrder IS NULL OR :newDropOrder IS NULL
                   OR (PICK_RS.STOP_ORDER < :newDropOrder AND DROP_RS.STOP_ORDER > :newPickupOrder))) AS BOOKED_SEATS,
             V.CAPACITY - (SELECT NVL(SUM(BD.SEAT_COUNT), 0) FROM BOOKING_DETAIL BD
               JOIN ROUTE_STOP PICK_RS ON PICK_RS.ROUTE_ID = BD.ROUTE_ID AND PICK_RS.ROUTE_STOP_ID = BD.PICKUP_ROUTE_STOP_ID
               JOIN ROUTE_STOP DROP_RS ON DROP_RS.ROUTE_ID = BD.ROUTE_ID AND DROP_RS.ROUTE_STOP_ID = BD.DROPOFF_ROUTE_STOP_ID
               WHERE BD.TRIP_ID = T.TRIP_ID AND BD.STATUS_CODE <> 0
                 AND (:newPickupOrder IS NULL OR :newDropOrder IS NULL
                   OR (PICK_RS.STOP_ORDER < :newDropOrder AND DROP_RS.STOP_ORDER > :newPickupOrder))) AS REMAINING_SEATS
      FROM TRIP T
      JOIN ROUTE R ON R.ROUTE_ID = T.ROUTE_ID
      JOIN VEHICLE V ON V.VEHICLE_ID = T.VEHICLE_ID
      JOIN VEHICLE_TYPE VT ON VT.VEHICLE_TYPE_ID = V.VEHICLE_TYPE_ID
      WHERE T.STATUS = 1
        AND R.STATUS = 1
        AND V.STATUS = 1
        AND (:routeId IS NULL OR T.ROUTE_ID = :routeId)
        AND (:serviceDate IS NULL OR TRUNC(T.DEPARTURE_AT) = TO_DATE(:serviceDate, 'YYYY-MM-DD'))
        AND (
          :pickupRouteStopId IS NULL
          OR EXISTS (
            SELECT 1
            FROM ROUTE_STOP PICKUP
            WHERE PICKUP.ROUTE_STOP_ID = :pickupRouteStopId
              AND PICKUP.ROUTE_ID = T.ROUTE_ID
              AND T.DEPARTURE_AT + NUMTODSINTERVAL(
                (SELECT NVL(SUM(PREV.MINUTES_FROM_PREV), 0)
                 FROM ROUTE_STOP PREV
                 WHERE PREV.ROUTE_ID = PICKUP.ROUTE_ID
                   AND PREV.STOP_ORDER <= PICKUP.STOP_ORDER), 'MINUTE'
              ) >= SYSTIMESTAMP + NUMTODSINTERVAL(20, 'MINUTE')
          )
        )
      ORDER BY T.DEPARTURE_AT
      `, { routeId, serviceDate, pickupRouteStopId, newPickupOrder, newDropOrder });
    });
    response.status(200).json({ trips });
  }));

  router.get('/trips/:tripId/seats', asyncHandler(async (request, response) => {
    const tripId = positiveId(request.params.tripId);
    const pickupRs = request.query.pickupRouteStopId === undefined ? null : positiveId(String(request.query.pickupRouteStopId));
    const dropRs = request.query.dropoffRouteStopId === undefined ? null : positiveId(String(request.query.dropoffRouteStopId));
    const result = await withConnection(pool, async (connection) => {
      const trips = await queryRows<DbRow>(connection, `
        SELECT T.TRIP_ID, T.STATUS, V.CAPACITY
        FROM TRIP T JOIN VEHICLE V ON V.VEHICLE_ID = T.VEHICLE_ID
        WHERE T.TRIP_ID = :tripId
      `, { tripId });
      if (!trips[0]) throw new HttpError(404, 'Trip not found');
      // ถ้าส่งช่วงมา นับเฉพาะ booking ที่ซ้อนช่วง (1→6 ไม่กินที่ 6→7)
      let newPickupOrder: number | null = null;
      let newDropOrder: number | null = null;
      if (pickupRs !== null && dropRs !== null) {
        const orders = await queryRows<DbRow>(connection, `
          SELECT ROUTE_STOP_ID, STOP_ORDER FROM ROUTE_STOP
          WHERE ROUTE_STOP_ID IN (:pickupRs, :dropRs)
        `, { pickupRs, dropRs });
        const pick = orders.find((r) => Number(r.ROUTE_STOP_ID) === pickupRs);
        const drop = orders.find((r) => Number(r.ROUTE_STOP_ID) === dropRs);
        if (pick && drop) {
          newPickupOrder = Number(pick.STOP_ORDER);
          newDropOrder = Number(drop.STOP_ORDER);
        }
      }
      const occupancy = await queryRows<DbRow>(connection, `
        SELECT NVL(SUM(BD.SEAT_COUNT), 0) AS BOOKED_COUNT
        FROM BOOKING_DETAIL BD
        JOIN ROUTE_STOP PICK_RS ON PICK_RS.ROUTE_ID = BD.ROUTE_ID AND PICK_RS.ROUTE_STOP_ID = BD.PICKUP_ROUTE_STOP_ID
        JOIN ROUTE_STOP DROP_RS ON DROP_RS.ROUTE_ID = BD.ROUTE_ID AND DROP_RS.ROUTE_STOP_ID = BD.DROPOFF_ROUTE_STOP_ID
        WHERE BD.TRIP_ID = :tripId AND BD.STATUS_CODE <> 0
          AND (:newPickupOrder IS NULL OR :newDropOrder IS NULL
            OR (PICK_RS.STOP_ORDER < :newDropOrder AND DROP_RS.STOP_ORDER > :newPickupOrder))
      `, { tripId, newPickupOrder, newDropOrder });
      const capacity = Number(trips[0].CAPACITY);
      const bookedCount = Number(occupancy[0]?.BOOKED_COUNT ?? 0);
      return {
        trip_id: tripId,
        trip_status: Number(trips[0].STATUS),
        capacity,
        booked_count: bookedCount,
        remaining_count: Math.max(0, capacity - bookedCount),
      };
    });
    response.status(200).json(result);
  }));

  return router;
}
