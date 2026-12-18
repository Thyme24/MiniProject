import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import oracledb from 'oracledb';
import { withConnection, withTransaction, queryRows, DbRow, oracleErrorNumber } from '../db/query';
import { asyncHandler, HttpError } from '../http/errors';
import { requireAuth, sessionFrom } from '../middleware/requireAuth';

function positiveId(value: unknown, name: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, `${name} must be a positive integer`);
  return id;
}

function bookingInput(body: unknown) {
  if (typeof body !== 'object' || body === null) throw new HttpError(400, 'Invalid booking request');
  const value = body as Record<string, unknown>;
  const tripId = positiveId(value.trip_id, 'trip_id');
  const pickupRouteStopId = positiveId(value.pickup_route_stop_id, 'pickup_route_stop_id');
  const dropoffRouteStopId = positiveId(value.dropoff_route_stop_id, 'dropoff_route_stop_id');
  const seatCount = positiveId(value.seat_count, 'seat_count');
  if (seatCount > 4) throw new HttpError(400, 'A booking must contain between 1 and 4 seats');
  return { tripId, pickupRouteStopId, dropoffRouteStopId, seatCount };
}

export function createBookingsRouter(pool: oracledb.Pool): Router {
  const router = Router();
  router.use(requireAuth('passenger'));

  router.get('/me', asyncHandler(async (request, response) => {
    const userId = Number(sessionFrom(response).userId);
    const filter = typeof request.query.filter === 'string' ? request.query.filter : 'all';
    if (!['all', 'upcoming', 'completed', 'cancelled'].includes(filter)) {
      throw new HttpError(400, 'filter must be all, upcoming, completed, or cancelled');
    }
    const statusFilter = filter === 'upcoming'
      ? `AND BD.STATUS_CODE IN (1, 2)
         AND T.STATUS IN (1, 2)
         AND T.DEPARTURE_AT + (
           SELECT NVL(SUM(RS.MINUTES_FROM_PREV), 0) / 1440
           FROM ROUTE_STOP RS
           JOIN ROUTE_STOP PICKUP_RS
             ON PICKUP_RS.ROUTE_ID = BD.ROUTE_ID
            AND PICKUP_RS.ROUTE_STOP_ID = BD.PICKUP_ROUTE_STOP_ID
           WHERE RS.ROUTE_ID = BD.ROUTE_ID
             AND RS.STOP_ORDER <= PICKUP_RS.STOP_ORDER
         ) > SYSDATE`
      : filter === 'completed'
        ? 'AND BD.STATUS_CODE IN (3, 4)'
        : filter === 'cancelled'
          ? 'AND BD.STATUS_CODE = 0'
          : '';

    const bookings = await withConnection(pool, (connection) => queryRows(connection, `
      SELECT B.BOOKING_ID,
             B.BOOKING_CODE,
             B.JOURNEY_TYPE,
             B.BOOKING_TIME,
             BD.DETAIL_ID,
             BD.TRIP_ID,
             BD.ROUTE_ID,
             BD.PICKUP_ROUTE_STOP_ID,
             BD.DROPOFF_ROUTE_STOP_ID,
             BD.SEAT_COUNT,
             BD.LEG_TYPE,
             BD.STATUS_CODE,
             BD.CHECKED_IN_AT,
             BD.CHECKED_IN_BY_EMPLOYEE_ID,
             BD.ALIGHTED_AT,
             BD.ALIGHTED_ROUTE_STOP_ID,
             T.DEPARTURE_AT,
             T.STATUS AS TRIP_STATUS,
             R.NAME AS ROUTE_NAME,
             PICKUP.STOP_ID AS PICKUP_STOP_ID,
             PICKUP.NAME AS PICKUP_STOP_NAME,
             DROPOFF.STOP_ID AS DROPOFF_STOP_ID,
             DROPOFF.NAME AS DROPOFF_STOP_NAME
      FROM BOOKING B
      JOIN BOOKING_DETAIL BD ON BD.BOOKING_ID = B.BOOKING_ID
      JOIN TRIP T ON T.TRIP_ID = BD.TRIP_ID
      JOIN ROUTE R ON R.ROUTE_ID = BD.ROUTE_ID
      JOIN ROUTE_STOP PICKUP_RS
        ON PICKUP_RS.ROUTE_ID = BD.ROUTE_ID
       AND PICKUP_RS.ROUTE_STOP_ID = BD.PICKUP_ROUTE_STOP_ID
      JOIN STOP PICKUP ON PICKUP.STOP_ID = PICKUP_RS.STOP_ID
      JOIN ROUTE_STOP DROPOFF_RS
        ON DROPOFF_RS.ROUTE_ID = BD.ROUTE_ID
       AND DROPOFF_RS.ROUTE_STOP_ID = BD.DROPOFF_ROUTE_STOP_ID
      JOIN STOP DROPOFF ON DROPOFF.STOP_ID = DROPOFF_RS.STOP_ID
      WHERE B.USER_ID = :userId ${statusFilter}
        AND NOT EXISTS (
          SELECT 1 FROM WEB_HIDDEN_RECORD H
          WHERE H.ENTITY_NAME = 'booking'
            AND H.RECORD_KEY = TO_CHAR(B.BOOKING_ID)
            AND H.OWNER_ID = TO_CHAR(B.USER_ID)
        )
      ORDER BY B.BOOKING_TIME DESC, BD.DETAIL_ID
    `, { userId }));
    response.status(200).json({ bookings });
  }));

  router.post('/', asyncHandler(async (request, response) => {
    const { tripId, pickupRouteStopId, dropoffRouteStopId, seatCount } = bookingInput(request.body);
    const userId = Number(sessionFrom(response).userId);
    const bookingCode = `SB-${randomBytes(16).toString('hex')}`;

    let result: { bookingId: number; bookingCode: string };
    try {
      result = await withTransaction(pool, async (connection) => {
        const trips = await queryRows<DbRow>(connection, `
          SELECT TRIP_ID, ROUTE_ID, STATUS, DEPARTURE_AT, VEHICLE_ID,
                 CASE
                   WHEN TRUNC(DEPARTURE_AT) BETWEEN
                     TO_DATE(TO_CHAR(SYSTIMESTAMP AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD'), 'YYYY-MM-DD')
                     AND TO_DATE(TO_CHAR(SYSTIMESTAMP AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD'), 'YYYY-MM-DD') + 1
                   THEN 1 ELSE 0
                 END AS BOOKING_DATE_OK
          FROM TRIP
          WHERE TRIP_ID = :tripId
          FOR UPDATE
        `, { tripId });
        const trip = trips[0];
        if (!trip) throw new HttpError(404, 'Trip not found');
        if (Number(trip.STATUS) !== 1) throw new HttpError(409, 'Trip is not open for booking');
        if (Number(trip.BOOKING_DATE_OK) !== 1) {
          throw new HttpError(409, 'Trips can only be booked for today or tomorrow');
        }

        const stops = await queryRows<DbRow>(connection, `
          SELECT PICKUP.STOP_ORDER AS PICKUP_ORDER,
                 DROPOFF.STOP_ORDER AS DROPOFF_ORDER
          FROM ROUTE_STOP PICKUP
          JOIN ROUTE_STOP DROPOFF ON DROPOFF.ROUTE_ID = PICKUP.ROUTE_ID
          WHERE PICKUP.ROUTE_ID = :routeId
            AND PICKUP.ROUTE_STOP_ID = :pickupRouteStopId
            AND DROPOFF.ROUTE_STOP_ID = :dropoffRouteStopId
        `, {
          routeId: Number(trip.ROUTE_ID),
          pickupRouteStopId,
          dropoffRouteStopId,
        });
        if (!stops[0]) throw new HttpError(400, 'Pickup and drop-off must be stops on the trip route');
        const pickupOrder = Number(stops[0].PICKUP_ORDER);
        const dropoffOrder = Number(stops[0].DROPOFF_ORDER);
        if (pickupOrder >= dropoffOrder) {
          throw new HttpError(400, 'Pickup must be before drop-off on the route');
        }

        const cutoff = await queryRows<DbRow>(connection, `
          SELECT CASE
                   WHEN T.DEPARTURE_AT + NUMTODSINTERVAL(
                     (SELECT NVL(SUM(RS.MINUTES_FROM_PREV), 0)
                      FROM ROUTE_STOP RS
                      WHERE RS.ROUTE_ID = T.ROUTE_ID
                        AND RS.STOP_ORDER <= PICKUP.STOP_ORDER), 'MINUTE'
                   ) >= SYSTIMESTAMP + NUMTODSINTERVAL(20, 'MINUTE')
                   THEN 1 ELSE 0
                 END AS CUTOFF_OK
          FROM TRIP T
          JOIN ROUTE_STOP PICKUP
            ON PICKUP.ROUTE_ID = T.ROUTE_ID
           AND PICKUP.ROUTE_STOP_ID = :pickupRouteStopId
          WHERE T.TRIP_ID = :tripId
        `, { pickupRouteStopId, tripId });
        if (Number(cutoff[0]?.CUTOFF_OK) !== 1) {
          throw new HttpError(409, 'Booking must be made at least 20 minutes before arrival at pickup');
        }

        const vehicles = await queryRows<DbRow>(connection, `
          SELECT CAPACITY FROM VEHICLE WHERE VEHICLE_ID = :vehicleId AND STATUS = 1
        `, { vehicleId: String(trip.VEHICLE_ID) });
        if (!vehicles[0]) throw new HttpError(409, 'Assigned vehicle is unavailable');
        const capacity = Number(vehicles[0].CAPACITY);
        const occupancy = await queryRows<DbRow>(connection, `
          SELECT NVL(SUM(BD.SEAT_COUNT), 0) AS BOOKED_COUNT
          FROM BOOKING_DETAIL BD
          JOIN ROUTE_STOP PICK_RS ON PICK_RS.ROUTE_ID = BD.ROUTE_ID AND PICK_RS.ROUTE_STOP_ID = BD.PICKUP_ROUTE_STOP_ID
          JOIN ROUTE_STOP DROP_RS ON DROP_RS.ROUTE_ID = BD.ROUTE_ID AND DROP_RS.ROUTE_STOP_ID = BD.DROPOFF_ROUTE_STOP_ID
          WHERE BD.TRIP_ID = :tripId AND BD.STATUS_CODE <> 0
            AND PICK_RS.STOP_ORDER < :newDropOrder AND DROP_RS.STOP_ORDER > :newPickupOrder
        `, { tripId, newPickupOrder: pickupOrder, newDropOrder: dropoffOrder });
        if (Number(occupancy[0]?.BOOKED_COUNT ?? 0) + seatCount > capacity) {
          throw new HttpError(409, 'Not enough seats remain on this trip');
        }

        await connection.execute(`
          INSERT INTO BOOKING (BOOKING_CODE, USER_ID, JOURNEY_TYPE)
          VALUES (:bookingCode, :userId, 'one-way')
        `, { bookingCode, userId });
        const ids = await queryRows<DbRow>(connection, `
          SELECT BOOKING_ID FROM BOOKING WHERE BOOKING_CODE = :bookingCode
        `, { bookingCode });
        const bookingId = Number(ids[0]?.BOOKING_ID);
        if (!Number.isSafeInteger(bookingId)) throw new Error('Booking insert did not return an identifier');

        await connection.execute(`
          INSERT INTO BOOKING_DETAIL (
            BOOKING_ID, TRIP_ID, ROUTE_ID,
            PICKUP_ROUTE_STOP_ID, DROPOFF_ROUTE_STOP_ID,
            SEAT_COUNT, LEG_TYPE, STATUS_CODE
          ) VALUES (
            :bookingId, :tripId, :routeId,
            :pickupRouteStopId, :dropoffRouteStopId,
            :seatCount, 'one-way', 1
          )
        `, {
          bookingId,
          tripId,
          routeId: Number(trip.ROUTE_ID),
          pickupRouteStopId,
          dropoffRouteStopId,
          seatCount,
        });
        return { bookingId, bookingCode };
      });
    } catch (error) {
      if (oracleErrorNumber(error) === 1) {
        throw new HttpError(409, 'One or more seats were booked concurrently; refresh availability');
      }
      throw error;
    }

    response.status(201).json({
      booking_id: result.bookingId,
      booking_code: result.bookingCode,
      qr_payload: result.bookingCode,
      trip_id: tripId,
      seat_count: seatCount,
      status_code: 1,
    });
  }));

  router.post('/:bookingId/cancel', asyncHandler(async (request, response) => {
    const bookingId = positiveId(request.params.bookingId, 'bookingId');
    const userId = Number(sessionFrom(response).userId);
    const cancelled = await withTransaction(pool, async (connection) => {
      const headers = await queryRows<DbRow>(connection, `
        SELECT BOOKING_ID FROM BOOKING
        WHERE BOOKING_ID = :bookingId AND USER_ID = :userId
        FOR UPDATE
      `, { bookingId, userId });
      if (!headers[0]) throw new HttpError(404, 'Booking not found');

      const detailRows = await queryRows<DbRow>(connection, `
        SELECT DETAIL_ID, TRIP_ID, STATUS_CODE, SEAT_COUNT
        FROM BOOKING_DETAIL
        WHERE BOOKING_ID = :bookingId
        ORDER BY TRIP_ID, DETAIL_ID
      `, { bookingId });
      if (detailRows.length === 0) throw new HttpError(404, 'Booking details not found');
      if (detailRows.some((row) => Number(row.STATUS_CODE) !== 1)) {
        throw new HttpError(409, 'Only confirmed booking details can be cancelled');
      }

      const tripIds = [...new Set(detailRows.map((row) => Number(row.TRIP_ID)))].sort((a, b) => a - b);
      for (const tripId of tripIds) {
        const trips = await queryRows<DbRow>(connection, `
          SELECT TRIP_ID, STATUS FROM TRIP WHERE TRIP_ID = :tripId FOR UPDATE
        `, { tripId });
        if (!trips[0] || Number(trips[0].STATUS) !== 1) {
          throw new HttpError(409, 'A booking can only be cancelled while its trip is open');
        }
      }

      const update = await connection.execute(`
        UPDATE BOOKING_DETAIL
        SET STATUS_CODE = 0
        WHERE BOOKING_ID = :bookingId AND STATUS_CODE = 1
      `, { bookingId });
      return detailRows.reduce((sum, row) => sum + Number(row.SEAT_COUNT), 0);
    });
    response.status(200).json({ booking_id: bookingId, status_code: 0, cancelled_seats: cancelled });
  }));

  router.post('/:bookingId/hide', asyncHandler(async (request, response) => {
    const bookingId = positiveId(request.params.bookingId, 'bookingId');
    const userId = Number(sessionFrom(response).userId);
    await withTransaction(pool, async (connection) => {
      const rows = await queryRows<DbRow>(connection, `
        SELECT BOOKING_ID FROM BOOKING
        WHERE BOOKING_ID = :bookingId AND USER_ID = :userId
        FOR UPDATE
      `, { bookingId, userId });
      if (!rows[0]) throw new HttpError(404, 'Booking not found');
      await connection.execute(`
        MERGE INTO WEB_HIDDEN_RECORD target
        USING (SELECT 'booking' ENTITY_NAME, :recordKey RECORD_KEY, :ownerId OWNER_ID FROM dual) source
        ON (target.ENTITY_NAME = source.ENTITY_NAME AND target.RECORD_KEY = source.RECORD_KEY AND target.OWNER_ID = source.OWNER_ID)
        WHEN NOT MATCHED THEN INSERT (ENTITY_NAME, RECORD_KEY, OWNER_ID)
          VALUES (source.ENTITY_NAME, source.RECORD_KEY, source.OWNER_ID)
      `, { recordKey: String(bookingId), ownerId: String(userId) });
    });
    response.status(200).json({ booking_id: bookingId, hidden: true });
  }));

  return router;
}
