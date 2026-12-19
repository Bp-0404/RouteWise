const express = require('express');
const path = require('path');
const dotenv = require('dotenv');
const bcrypt = require('bcrypt');
const session = require('express-session');
// Load this project's own .env file, regardless of the terminal's working directory.
dotenv.config({ path: path.join(__dirname, '.env') });
const db = require('./config/db');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// Sessions keep a small user record in the browser's signed session cookie.
app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: false, // Use HTTPS and set this to true when deploying.
    maxAge: 1000 * 60 * 60 * 2,
  },
}));

// Serve the files in the public folder (CSS, browser JavaScript, and images).
app.use(express.static(path.join(__dirname, 'public')));

// Show the homepage when someone opens http://localhost:3000.
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

// Check that the app can send a simple query to MySQL.
app.get('/test-db', async (req, res) => {
  if (!databaseIsConfigured(res)) return;

  try {
    const [rows] = await db.query('SELECT 1 AS database_connection');
    res.json({ success: true, message: 'Database connection is working.', result: rows[0] });
  } catch (error) {
    // Return only the MySQL error code so credentials and connection details stay private.
    console.error('Database connection test failed:', error.code || 'UNKNOWN_ERROR');
    res.status(500).json({
      success: false,
      message: 'Database connection failed. Check the MySQL server and local .env settings.',
      errorCode: error.code || 'UNKNOWN_ERROR',
    });
  }
});

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function localDateString(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

app.get('/api/routes/cities', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT city FROM (
         SELECT source_city AS city FROM routes
         UNION
         SELECT destination_city AS city FROM routes
       ) AS route_cities ORDER BY city`,
    );
    res.json({ success: true, cities: rows.map((row) => row.city) });
  } catch (error) {
    console.error('Route city list failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Route choices are unavailable right now.' });
  }
});

app.get('/api/trips/search', async (req, res) => {
  const source = String(req.query.source || '').trim();
  const destination = String(req.query.destination || '').trim();
  const journeyDate = String(req.query.journeyDate || '').trim();

  if (!source || !destination || !journeyDate) {
    return res.status(400).json({ success: false, message: 'Choose a departure city, destination, and travel date.' });
  }
  if (source.toLocaleLowerCase() === destination.toLocaleLowerCase()) {
    return res.status(400).json({ success: false, message: 'Choose two different cities for your trip.' });
  }
  if (!isCalendarDate(journeyDate)) {
    return res.status(400).json({ success: false, message: 'Enter a valid travel date.' });
  }

  if (journeyDate < localDateString()) {
    return res.status(400).json({ success: false, message: 'Travel date must be today or later.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    const [trips] = await db.execute(
      `SELECT
         t.trip_id AS trip_id,
         b.operator_name AS bus_name,
         b.bus_number,
         b.bus_type,
         r.source_city AS source,
         r.destination_city AS destination,
         DATE_FORMAT(t.departure_time, '%H:%i') AS departure_time,
         DATE_FORMAT(t.departure_time, '%Y-%m-%d') AS journey_date,
         r.distance_km,
         r.base_fare AS fare,
         GREATEST(LEAST(t.available_seats,
           b.total_seats - (SELECT COUNT(*) FROM bookings bk WHERE bk.trip_id = t.trip_id)), 0) AS available_seats,
         t.status
       FROM trips t
       JOIN routes r ON r.route_id = t.route_id
       JOIN buses b ON b.bus_id = t.bus_id
       WHERE LOWER(r.source_city) = LOWER(?)
         AND LOWER(r.destination_city) = LOWER(?)
         AND DATE(t.departure_time) = ?
         AND t.status = 'SCHEDULED'
       ORDER BY t.departure_time`,
      [source, destination, journeyDate],
    );

    res.json({ success: true, trips });
  } catch (error) {
    // Include the MySQL error message in the server terminal for debugging.
    // Do not return the message to the browser, since SQL errors can expose schema details.
    console.error('Bus search SQL failure:', {
      code: error.code || 'UNKNOWN_ERROR',
      message: error.message || 'No error message supplied by MySQL.',
      sqlState: error.sqlState || null,
    });
    res.status(503).json({
      success: false,
      message: 'Bus search is temporarily unavailable. Check your MySQL connection and try again.',
    });
  }
});

function isPositiveInteger(value) {
  return /^\d+$/.test(String(value)) && Number(value) > 0;
}

function requireApiLogin(req, res, next) {
  if (req.session.user) return next();
  return res.status(401).json({ success: false, message: 'Please log in before confirming a booking.' });
}

app.get('/trips/:tripId/seats', (req, res) => {
  if (!isPositiveInteger(req.params.tripId)) return res.status(404).send('Trip not found.');
  res.sendFile(path.join(__dirname, 'views', 'seat-selection.html'));
});

app.get('/api/trips/:tripId/seats', async (req, res) => {
  if (!isPositiveInteger(req.params.tripId)) {
    return res.status(400).json({ success: false, message: 'That trip number is not valid.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    const [tripRows] = await db.execute(
      `SELECT t.trip_id AS tripId, b.operator_name AS busName, b.bus_type AS busType,
              r.source_city AS source, r.destination_city AS destination,
              DATE_FORMAT(t.departure_time, '%Y-%m-%d') AS journeyDate,
              DATE_FORMAT(t.departure_time, '%H:%i') AS departureTime,
              r.base_fare AS fare, b.total_seats AS totalSeats,
              GREATEST(LEAST(t.available_seats,
                b.total_seats - (SELECT COUNT(*) FROM bookings bk WHERE bk.trip_id = t.trip_id)), 0) AS availableSeats,
              t.status
       FROM trips t
       JOIN buses b ON b.bus_id = t.bus_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE t.trip_id = ?`,
      [Number(req.params.tripId)],
    );

    if (tripRows.length === 0) {
      return res.status(404).json({ success: false, message: 'This trip could not be found.' });
    }

    const [bookings] = await db.execute(
      `SELECT seat_number AS seatNumber
       FROM bookings
       WHERE trip_id = ?`,
      [Number(req.params.tripId)],
    );
    const occupiedSeats = new Set(bookings.map((booking) => booking.seatNumber));
    const seats = Array.from({ length: Number(tripRows[0].totalSeats) }, (_, index) => {
      const seatNumber = `S${index + 1}`;
      return { seatNumber, isBooked: occupiedSeats.has(seatNumber) };
    });
    res.json({ success: true, trip: tripRows[0], seats });
  } catch (error) {
    console.error('Seat list request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Seat information is unavailable. Check your MySQL connection and try again.' });
  }
});

app.post('/api/trips/:tripId/book', requireApiLogin, async (req, res) => {
  const tripId = Number(req.params.tripId);
  const seatNumbers = req.body.seatNumbers;

  if (!isPositiveInteger(req.params.tripId)) {
    return res.status(400).json({ success: false, message: 'That trip number is not valid.' });
  }
  if (!Array.isArray(seatNumbers) || seatNumbers.length === 0 || seatNumbers.length > 100
      || seatNumbers.some((seat) => typeof seat !== 'string' || !/^S\d{1,4}$/.test(seat))
      || new Set(seatNumbers).size !== seatNumbers.length) {
    return res.status(400).json({ success: false, message: 'Select one or more valid seats.' });
  }
  if (!databaseIsConfigured(res)) return;

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();

    // Lock this trip so two app requests cannot check availability at the same time.
    const [trips] = await connection.execute(
      `SELECT t.trip_id AS tripId, t.bus_id AS busId, t.available_seats AS availableSeats,
              t.status, b.total_seats AS totalSeats, r.base_fare AS fare
       FROM trips t
       JOIN buses b ON b.bus_id = t.bus_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE t.trip_id = ? FOR UPDATE`,
      [tripId],
    );
    if (trips.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'This trip could not be found.' });
    }
    const trip = trips[0];
    if (trip.status !== 'SCHEDULED') {
      await connection.rollback();
      return res.status(409).json({ success: false, message: 'This trip is not available for booking.' });
    }
    const validSeatNumbers = new Set(
      Array.from({ length: Number(trip.totalSeats) }, (_, index) => `S${index + 1}`),
    );
    if (seatNumbers.some((seat) => !validSeatNumbers.has(seat))) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: 'One or more selected seats do not belong to this bus.' });
    }
    const placeholders = seatNumbers.map(() => '?').join(', ');
    const [bookedSeats] = await connection.execute(
      `SELECT seat_number AS seatNumber FROM bookings
       WHERE trip_id = ? AND seat_number IN (${placeholders}) FOR UPDATE`,
      [tripId, ...seatNumbers],
    );
    if (bookedSeats.length > 0) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message: 'One or more seats were just reserved. Refresh the seat map and choose again.',
      });
    }

    const actualAvailable = Number(trip.totalSeats) - Number((await connection.execute(
      'SELECT COUNT(*) AS occupied FROM bookings WHERE trip_id = ?', [tripId],
    ))[0][0].occupied);
    const safeAvailable = Math.min(Number(trip.availableSeats), actualAvailable);
    if (safeAvailable < seatNumbers.length) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: 'There are not enough seats left on this trip.' });
    }

    const fare = Number(trip.fare);
    const bookingIds = [];
    for (const seatNumber of seatNumbers) {
      const [booking] = await connection.execute(
        `INSERT INTO bookings (user_id, trip_id, seat_number, booking_time, total_amount, booking_status)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, 'CONFIRMED')`,
        [req.session.user.userId, tripId, seatNumber, fare.toFixed(2)],
      );
      bookingIds.push(booking.insertId);
    }
    const [availabilityUpdate] = await connection.execute(
      'UPDATE trips SET available_seats = available_seats - ? WHERE trip_id = ? AND available_seats >= ?',
      [seatNumbers.length, tripId, seatNumbers.length],
    );
    if (availabilityUpdate.affectedRows !== 1) {
      throw new Error('Trip seat count changed before booking completed.');
    }

    await connection.commit();
    res.status(201).json({
      success: true,
      bookingIds,
      redirect: `/bookings/confirmation?ids=${bookingIds.join(',')}`,
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: 'One or more seats were just reserved. Refresh the seat map and choose again.',
      });
    }
    console.error('Booking transaction failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'The booking could not be completed. Please try again.' });
  } finally {
    if (connection) connection.release();
  }
});

app.get('/bookings/:bookingId/confirmation', isAuthenticated, (req, res) => {
  if (!isPositiveInteger(req.params.bookingId)) return res.redirect('/dashboard');
  res.sendFile(path.join(__dirname, 'views', 'booking-confirmation.html'));
});

app.get('/bookings/confirmation', isAuthenticated, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'booking-confirmation.html'));
});

app.get('/api/bookings/:bookingId', requireApiLogin, async (req, res) => {
  if (!isPositiveInteger(req.params.bookingId)) {
    return res.status(400).json({ success: false, message: 'That booking number is not valid.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    const [rows] = await db.execute(bookingDetailsSql + `
       WHERE bk.booking_id = ? AND bk.user_id = ?`,
      [Number(req.params.bookingId), req.session.user.userId],
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'This booking could not be found.' });
    }
    res.json({ success: true, booking: summarizeBookings(rows) });
  } catch (error) {
    console.error('Booking confirmation request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Booking details are unavailable. Please try again.' });
  }
});

const bookingDetailsSql = `SELECT bk.booking_id AS bookingId, bk.total_amount AS totalAmount,
       bk.booking_status AS bookingStatus, bk.booking_time AS bookingTime,
       bk.seat_number AS seatNumber, u.full_name AS passengerName,
       b.operator_name AS busName, b.bus_number AS busNumber, b.bus_type AS busType,
       r.source_city AS source, r.destination_city AS destination,
       DATE_FORMAT(t.departure_time, '%Y-%m-%d') AS journeyDate,
       DATE_FORMAT(t.departure_time, '%H:%i') AS departureTime
       FROM bookings bk
       JOIN users u ON u.user_id = bk.user_id
       JOIN trips t ON t.trip_id = bk.trip_id
       JOIN buses b ON b.bus_id = t.bus_id
       JOIN routes r ON r.route_id = t.route_id`;

function summarizeBookings(rows) {
  return {
    bookingId: rows[0].bookingId,
    bookingIds: rows.map((row) => row.bookingId),
    totalAmount: rows.reduce((sum, row) => sum + Number(row.totalAmount), 0).toFixed(2),
    bookingStatus: rows.every((row) => row.bookingStatus === 'CONFIRMED') ? 'CONFIRMED' : rows[0].bookingStatus,
    busName: rows[0].busName,
    busNumber: rows[0].busNumber,
    busType: rows[0].busType,
    passengerName: rows[0].passengerName,
    farePerSeat: rows[0].totalAmount,
    source: rows[0].source,
    destination: rows[0].destination,
    journeyDate: rows[0].journeyDate,
    departureTime: rows[0].departureTime,
    seats: rows.map((row) => row.seatNumber),
  };
}

app.get('/api/bookings', requireApiLogin, async (req, res) => {
  const ids = String(req.query.ids || '').split(',');
  if (ids.length < 1 || ids.length > 100 || ids.some((id) => !isPositiveInteger(id))) {
    return res.status(400).json({ success: false, message: 'That booking list is not valid.' });
  }
  try {
    const placeholders = ids.map(() => '?').join(', ');
    const [rows] = await db.execute(
      bookingDetailsSql + ` WHERE bk.booking_id IN (${placeholders}) AND bk.user_id = ? ORDER BY bk.booking_id`,
      [...ids.map(Number), req.session.user.userId],
    );
    if (rows.length !== ids.length) return res.status(404).json({ success: false, message: 'One or more bookings could not be found.' });
    res.json({ success: true, booking: summarizeBookings(rows) });
  } catch (error) {
    console.error('Booking confirmation request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Booking details are unavailable. Please try again.' });
  }
});

app.get('/api/my-bookings', requireApiLogin, async (req, res) => {
  try {
    const [rows] = await db.execute(
      `SELECT bk.booking_id AS bookingId, bk.seat_number AS seatNumber,
              bk.total_amount AS totalAmount, bk.booking_status AS bookingStatus,
              bk.booking_time AS bookingTime, b.operator_name AS busName,
              r.source_city AS source, r.destination_city AS destination,
              DATE_FORMAT(t.departure_time, '%Y-%m-%d %H:%i') AS departureDateTime
       FROM bookings bk
       JOIN trips t ON t.trip_id = bk.trip_id
       JOIN buses b ON b.bus_id = t.bus_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE bk.user_id = ?
       ORDER BY bk.booking_time DESC, bk.booking_id DESC`,
      [req.session.user.userId],
    );
    res.json({ success: true, bookings: rows });
  } catch (error) {
    console.error('My bookings request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Your bookings are unavailable right now.' });
  }
});

app.get('/api/profile', isAuthenticated, async (req, res) => {
  try {
    const [rows] = await db.execute(
      'SELECT full_name AS name, email, phone, role FROM users WHERE user_id = ?',
      [req.session.user.userId],
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Account not found.' });
    res.json({ success: true, user: rows[0] });
  } catch (error) {
    console.error('Profile request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Profile is unavailable right now.' });
  }
});

// Keep the booking row as history; this database's unique (trip_id, seat_number)
// key also means a cancelled seat cannot be assigned to a different booking.
app.post('/api/bookings/:bookingId/cancel', requireApiLogin, async (req, res) => {
  if (!isPositiveInteger(req.params.bookingId)) {
    return res.status(400).json({ success: false, message: 'That booking number is not valid.' });
  }

  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT bk.booking_status AS bookingStatus,
              t.departure_time > CURRENT_TIMESTAMP AS canCancel
       FROM bookings bk
       JOIN trips t ON t.trip_id = bk.trip_id
       WHERE bk.booking_id = ? AND bk.user_id = ?
       FOR UPDATE`,
      [Number(req.params.bookingId), req.session.user.userId],
    );

    if (rows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'This booking could not be found.' });
    }
    if (rows[0].bookingStatus !== 'CONFIRMED') {
      await connection.rollback();
      return res.status(409).json({ success: false, message: 'This booking is already cancelled.' });
    }
    if (!Number(rows[0].canCancel)) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: 'A trip that has already departed cannot be cancelled.' });
    }

    await connection.execute(
      `UPDATE bookings SET booking_status = 'CANCELLED'
       WHERE booking_id = ? AND user_id = ? AND booking_status = 'CONFIRMED'`,
      [Number(req.params.bookingId), req.session.user.userId],
    );
    await connection.commit();
    res.json({
      success: true,
      message: 'Booking cancelled. The seat remains unavailable because the existing database prevents reusing a seat number for the same trip.',
    });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    console.error('Booking cancellation failed:', error.code || 'UNKNOWN_ERROR', error.message || '');
    res.status(503).json({ success: false, message: 'The booking could not be cancelled. Please try again.' });
  } finally {
    if (connection) connection.release();
  }
});

function databaseIsConfigured(res) {
  // A blank password can be valid for a local MySQL account. Let MySQL decide
  // whether these connection settings work instead of blocking by password presence.
  return true;
}

function handleDatabaseError(res, error) {
  // Keep database details and credentials out of browser responses and logs.
  console.error('Authentication database request failed:', error.code || 'UNKNOWN_ERROR');
  res.status(503).json({
    success: false,
    message: 'The database is unavailable. Check that MySQL is running and your local .env settings are correct.',
  });
}

function isAuthenticated(req, res, next) {
  if (req.session.user) return next();
  return res.redirect('/login');
}

function saveUserSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((regenerateError) => {
      if (regenerateError) return reject(regenerateError);
      req.session.user = user;
      req.session.save((saveError) => {
        if (saveError) return reject(saveError);
        resolve();
      });
    });
  });
}

app.get('/register', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'register.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

app.get('/dashboard', isAuthenticated, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'dashboard.html'));
});

function requireAdminPage(req, res, next) {
  if (!req.session.user) return res.redirect('/login?returnTo=/admin');
  if (req.session.user.role !== 'admin') {
    return res.status(403).sendFile(path.join(__dirname, 'views', 'admin-forbidden.html'));
  }
  return next();
}

function requireAdminApi(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Please log in to continue.' });
  }
  if (req.session.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Admin access is required for this action.' });
  }
  return next();
}

app.get('/admin', requireAdminPage, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'admin.html'));
});

function validateBusDetails(body) {
  const operatorName = String(body.operatorName || '').trim();
  const busNumber = String(body.busNumber || '').trim().toUpperCase();
  const busType = String(body.busType || '').trim();
  const totalSeats = Number(body.totalSeats);

  if (!operatorName || operatorName.length > 100) return { message: 'Operator name is required (up to 100 characters).' };
  if (!busNumber || busNumber.length > 20) return { message: 'Bus number is required (up to 20 characters).' };
  if (!['AC Sleeper', 'Non-AC Seater', 'Volvo Multi-Axle'].includes(busType)) {
    return { message: 'Choose a supported bus type.' };
  }
  if (!Number.isInteger(totalSeats) || totalSeats < 1 || totalSeats > 9999) {
    return { message: 'Enter a whole number of seats between 1 and 9999.' };
  }
  return { operatorName, busNumber, busType, totalSeats };
}

function isValidTripTime(value) {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
}

app.get('/api/admin/summary', requireAdminApi, async (req, res) => {
  if (!databaseIsConfigured(res)) return;
  try {
    const [rows] = await db.query(
      `SELECT
         (SELECT COUNT(*) FROM users) AS totalUsers,
         (SELECT COUNT(*) FROM buses) AS totalBuses,
         (SELECT COUNT(*) FROM routes) AS totalRoutes,
         (SELECT COUNT(*) FROM trips) AS totalTrips,
         (SELECT COUNT(*) FROM bookings) AS totalBookings`,
    );
    res.json({ success: true, summary: rows[0] });
  } catch (error) {
    console.error('Admin summary request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Dashboard totals are unavailable. Check the database connection.' });
  }
});

app.get('/api/admin/users', requireAdminApi, async (req, res) => {
  try {
    const [users] = await db.query(
      'SELECT user_id AS userId, full_name AS name, email, phone, role FROM users ORDER BY user_id DESC',
    );
    res.json({ success: true, users });
  } catch (error) {
    console.error('Admin user list failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'User list is unavailable.' });
  }
});

app.get('/api/admin/buses', requireAdminApi, async (req, res) => {
  if (!databaseIsConfigured(res)) return;
  try {
    const [buses] = await db.query(
      `SELECT b.bus_id AS busId, b.operator_name AS operatorName, b.bus_number AS busNumber,
              b.bus_type AS busType, b.total_seats AS totalSeats
       FROM buses b ORDER BY b.operator_name`,
    );
    res.json({ success: true, buses });
  } catch (error) {
    console.error('Admin bus list request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Bus list is unavailable. Check the database connection.' });
  }
});

app.post('/api/admin/buses', requireAdminApi, async (req, res) => {
  const details = validateBusDetails(req.body);
  if (details.message) return res.status(400).json({ success: false, message: details.message });
  if (!databaseIsConfigured(res)) return;

  try {
    const [result] = await db.execute(
      'INSERT INTO buses (operator_name, bus_number, bus_type, total_seats) VALUES (?, ?, ?, ?)',
      [details.operatorName, details.busNumber, details.busType, details.totalSeats],
    );
    res.status(201).json({ success: true, message: 'Bus added.', busId: result.insertId });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, message: 'That bus number is already in use.' });
    }
    console.error('Admin add bus failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Bus could not be added. Check the database connection.' });
  }
});

app.post('/api/admin/buses/:busId', requireAdminApi, async (req, res) => {
  if (!isPositiveInteger(req.params.busId)) {
    return res.status(400).json({ success: false, message: 'That bus number is not valid.' });
  }
  const details = validateBusDetails(req.body);
  if (details.message) return res.status(400).json({ success: false, message: details.message });
  if (!databaseIsConfigured(res)) return;

  try {
    const busId = Number(req.params.busId);
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [buses] = await connection.execute('SELECT bus_id, total_seats FROM buses WHERE bus_id = ? FOR UPDATE', [busId]);
    if (buses.length === 0) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Bus not found.' });
    }
      const [reservationRows] = await connection.execute(
        `SELECT COUNT(*) AS reservationCount FROM bookings bk
         JOIN trips t ON t.trip_id = bk.trip_id WHERE t.bus_id = ?`, [busId],
      );
      if (Number(buses[0].total_seats) !== details.totalSeats && Number(reservationRows[0].reservationCount) > 0) {
        await connection.rollback();
        return res.status(409).json({ success: false, message: 'Seat capacity cannot change while this bus has booking records.' });
      }
      await connection.execute(
        'UPDATE buses SET operator_name = ?, bus_number = ?, bus_type = ?, total_seats = ? WHERE bus_id = ?',
        [details.operatorName, details.busNumber, details.busType, details.totalSeats, busId],
      );
      if (Number(buses[0].total_seats) !== details.totalSeats) {
        await connection.execute('UPDATE trips SET available_seats = ? WHERE bus_id = ?', [details.totalSeats, busId]);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    res.json({ success: true, message: 'Bus details updated.' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, message: 'That bus number is already in use.' });
    }
    console.error('Admin edit bus failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Bus details could not be updated. Check the database connection.' });
  }
});

app.get('/api/admin/routes', requireAdminApi, async (req, res) => {
  if (!databaseIsConfigured(res)) return;
  try {
    const [routes] = await db.query(
      `SELECT route_id AS routeId, source_city AS source, destination_city AS destination,
              distance_km AS distance, base_fare AS baseFare
       FROM routes ORDER BY source_city, destination_city`,
    );
    res.json({ success: true, routes });
  } catch (error) {
    console.error('Admin route list request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Route list is unavailable. Check the database connection.' });
  }
});

app.post('/api/admin/routes', requireAdminApi, async (req, res) => {
  const source = String(req.body.source || '').trim();
  const destination = String(req.body.destination || '').trim();
  const distance = String(req.body.distance || '').trim();
  const baseFare = String(req.body.baseFare || '').trim();
  if (!source || source.length > 60 || !destination || destination.length > 60) {
    return res.status(400).json({ success: false, message: 'Enter source and destination names up to 60 characters.' });
  }
  if (source.toLocaleLowerCase() === destination.toLocaleLowerCase()) {
    return res.status(400).json({ success: false, message: 'Source and destination must be different cities.' });
  }
  if (!/^\d+$/.test(distance) || Number(distance) < 1 || Number(distance) > 2147483647) {
    return res.status(400).json({ success: false, message: 'Enter a positive whole distance in kilometres.' });
  }
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(baseFare)) {
    return res.status(400).json({ success: false, message: 'Enter a valid base fare.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    await db.execute(
      'INSERT INTO routes (source_city, destination_city, distance_km, base_fare) VALUES (?, ?, ?, ?)',
      [source, destination, distance, baseFare],
    );
    res.status(201).json({ success: true, message: 'Route added.' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, message: 'That source and destination route already exists.' });
    }
    console.error('Admin add route failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Route could not be added. Check the database connection.' });
  }
});

app.post('/api/admin/routes/:routeId', requireAdminApi, async (req, res) => {
  const routeId = Number(req.params.routeId);
  const source = String(req.body.source || '').trim();
  const destination = String(req.body.destination || '').trim();
  const distance = Number(req.body.distance);
  const fare = Number(req.body.baseFare);
  if (!isPositiveInteger(req.params.routeId) || !source || !destination
      || source.length > 60 || destination.length > 60
      || source.toLowerCase() === destination.toLowerCase()
      || !Number.isInteger(distance) || distance < 1 || distance > 2147483647
      || !Number.isFinite(fare) || fare < 0 || fare > 999999.99
      || !/^\d+(?:\.\d{1,2})?$/.test(String(req.body.baseFare))) {
    return res.status(400).json({ success: false, message: 'Enter different cities, a whole distance and a valid fare.' });
  }
  try {
    const [result] = await db.execute(
      'UPDATE routes SET source_city = ?, destination_city = ?, distance_km = ?, base_fare = ? WHERE route_id = ?',
      [source, destination, distance, fare, routeId],
    );
    if (!result.affectedRows) return res.status(404).json({ success: false, message: 'Route not found.' });
    res.json({ success: true, message: 'Route updated.' });
  } catch (error) {
    res.status(error.code === 'ER_DUP_ENTRY' ? 409 : 503).json({ success: false, message: 'Route could not be updated.' });
  }
});

app.get('/api/admin/trips', requireAdminApi, async (req, res) => {
  if (!databaseIsConfigured(res)) return;
  try {
    const [trips] = await db.query(
      `SELECT t.trip_id AS tripId, t.bus_id AS busId, t.route_id AS routeId, b.operator_name AS busName,
              r.source_city AS source, r.destination_city AS destination,
              DATE_FORMAT(t.departure_time, '%Y-%m-%d') AS journeyDate,
              DATE_FORMAT(t.departure_time, '%H:%i') AS departureTime,
              DATE_FORMAT(t.departure_time, '%Y-%m-%dT%H:%i') AS departureDateTime,
              r.base_fare AS fare, t.available_seats AS availableSeats, t.status
       FROM trips t JOIN buses b ON b.bus_id=t.bus_id JOIN routes r ON r.route_id=t.route_id
       ORDER BY t.departure_time DESC`,
    );
    res.json({ success: true, trips });
  } catch (error) {
    console.error('Admin trip list request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Trip list is unavailable. Check the database connection.' });
  }
});

app.post('/api/admin/trips', requireAdminApi, async (req, res) => {
  const busId = String(req.body.busId || '');
  const routeId = String(req.body.routeId || '');
  const departureDateTime = String(req.body.departureDateTime || '').trim();

  if (!isPositiveInteger(busId) || !isPositiveInteger(routeId)) {
    return res.status(400).json({ success: false, message: 'Choose a valid bus and route.' });
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(departureDateTime)
      || !isValidTripTime(departureDateTime.slice(11))
      || new Date(departureDateTime).getTime() <= Date.now()
      || !isCalendarDate(departureDateTime.slice(0, 10))) {
    return res.status(400).json({ success: false, message: 'Choose a valid departure date and time that is not in the past.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    const [buses] = await db.execute('SELECT total_seats FROM buses WHERE bus_id = ?', [Number(busId)]);
    if (buses.length === 0) return res.status(400).json({ success: false, message: 'Choose an existing bus.' });
    const mysqlDateTime = `${departureDateTime.replace('T', ' ')}:00`;
    const [result] = await db.execute(
      `INSERT INTO trips (bus_id, route_id, departure_time, available_seats, status)
       VALUES (?, ?, ?, ?, 'SCHEDULED')`,
      [Number(busId), Number(routeId), mysqlDateTime, buses[0].total_seats],
    );
    res.status(201).json({ success: true, message: 'Trip created.', tripId: result.insertId });
  } catch (error) {
    if (error.code === 'ER_NO_REFERENCED_ROW_2') {
      return res.status(400).json({ success: false, message: 'The selected bus or route no longer exists.' });
    }
    console.error('Admin create trip failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Trip could not be created. Check the database connection.' });
  }
});

app.post('/api/admin/trips/:tripId', requireAdminApi, async (req, res) => {
  const tripId = Number(req.params.tripId);
  const busId = Number(req.body.busId);
  const routeId = Number(req.body.routeId);
  const departure = String(req.body.departureDateTime || '');
  const status = String(req.body.status || '');
  if (![req.params.tripId, req.body.busId, req.body.routeId].every(isPositiveInteger)
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(departure)
      || !isCalendarDate(departure.slice(0, 10)) || !isValidTripTime(departure.slice(11))
      || !['SCHEDULED', 'CANCELLED', 'COMPLETED'].includes(status)
      || (status === 'SCHEDULED' && new Date(departure).getTime() <= Date.now())) {
    return res.status(400).json({ success: false, message: 'Choose valid trip details and a future departure for scheduled trips.' });
  }
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [trips] = await connection.execute('SELECT * FROM trips WHERE trip_id = ? FOR UPDATE', [tripId]);
    const [buses] = await connection.execute('SELECT total_seats FROM buses WHERE bus_id = ? FOR SHARE', [busId]);
    const [routes] = await connection.execute('SELECT route_id FROM routes WHERE route_id = ? FOR SHARE', [routeId]);
    if (!trips.length || !buses.length || !routes.length) {
      await connection.rollback();
      return res.status(404).json({ success: false, message: 'Trip, bus or route not found.' });
    }
    const [counts] = await connection.execute('SELECT COUNT(*) AS total FROM bookings WHERE trip_id = ?', [tripId]);
    const booked = Number(counts[0].total);
    if (booked && (Number(trips[0].bus_id) !== busId || Number(trips[0].route_id) !== routeId)) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: 'A trip with bookings cannot change its bus or route.' });
    }
    const capacity = Number(buses[0].total_seats);
    if (booked > capacity) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: 'Bus capacity is below the number of booked seats.' });
    }
    const available = Math.min(Math.max(0, capacity - booked),
      Number(trips[0].bus_id) === busId ? Math.max(0, Number(trips[0].available_seats)) : capacity);
    await connection.execute(
      'UPDATE trips SET bus_id = ?, route_id = ?, departure_time = ?, available_seats = ?, status = ? WHERE trip_id = ?',
      [busId, routeId, `${departure.replace('T', ' ')}:00`, available, status, tripId],
    );
    await connection.commit();
    res.json({ success: true, message: 'Trip updated.' });
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    console.error('Admin edit trip failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Trip could not be updated.' });
  } finally {
    if (connection) connection.release();
  }
});

app.get('/api/admin/bookings', requireAdminApi, async (req, res) => {
  if (!databaseIsConfigured(res)) return;
  try {
    const [bookings] = await db.query(
      `SELECT bk.booking_id AS bookingId, u.full_name AS userName, u.email,
              b.operator_name AS busName, r.source_city AS source, r.destination_city AS destination,
              DATE_FORMAT(t.departure_time, '%Y-%m-%d %H:%i') AS journeyDateTime,
              bk.seat_number AS seats,
              bk.total_amount AS totalAmount, bk.booking_status AS bookingStatus,
              bk.booking_time AS bookingDate
       FROM bookings bk
       JOIN users u ON u.user_id = bk.user_id
       JOIN trips t ON t.trip_id = bk.trip_id
       JOIN buses b ON b.bus_id = t.bus_id
       JOIN routes r ON r.route_id = t.route_id
       ORDER BY bk.booking_time DESC`,
    );
    res.json({ success: true, bookings });
  } catch (error) {
    console.error('Admin booking list request failed:', error.code || 'UNKNOWN_ERROR');
    res.status(503).json({ success: false, message: 'Booking list is unavailable. Check the database connection.' });
  }
});

app.post('/register', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const confirmPassword = String(req.body.confirmPassword || '');

  if (name.length < 2 || name.length > 100) {
    return res.status(400).json({ success: false, message: 'Enter a name between 2 and 100 characters.' });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
  }
  if (!/^[+()\d\s-]{0,20}$/.test(phone)) {
    return res.status(400).json({ success: false, message: 'Enter a phone number with up to 20 digits or symbols.' });
  }
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ success: false, message: 'Use a password with at least 8 characters (maximum 72 bytes).' });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ success: false, message: 'The passwords do not match.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    const [existingUsers] = await db.execute('SELECT user_id FROM users WHERE email = ? LIMIT 1', [email]);
    if (existingUsers.length > 0) {
      return res.status(409).json({ success: false, message: 'An account with that email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    // The existing users table requires phone, so an omitted optional phone is stored as an empty string.
    const [result] = await db.execute(
      'INSERT INTO users (full_name, email, password_hash, phone) VALUES (?, ?, ?, ?)',
      [name, email, passwordHash, phone],
    );

    await saveUserSession(req, {
      userId: result.insertId,
      name,
      email,
      role: 'user',
    });

    res.status(201).json({ success: true, message: 'Your account is ready.', redirect: '/dashboard' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ success: false, message: 'An account with that email already exists.' });
    }
    handleDatabaseError(res, error);
  }
});

app.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Enter your email and password.' });
  }
  if (!databaseIsConfigured(res)) return;

  try {
    const [users] = await db.execute(
      'SELECT user_id, full_name, email, password_hash, role FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    if (users.length === 0 || !users[0].password_hash || !(await bcrypt.compare(password, users[0].password_hash))) {
      return res.status(401).json({ success: false, message: 'Email or password is incorrect.' });
    }

    const user = users[0];
    await saveUserSession(req, {
      userId: user.user_id,
      name: user.full_name,
      email: user.email,
      role: user.role,
    });

    // Only accept a local seat page as a post-login destination.
    const returnTo = String(req.body.returnTo || '');
    const defaultRoute = user.role === 'admin' ? '/admin' : '/dashboard';
    const safeReturnTo = /^\/trips\/\d+\/seats$/.test(returnTo)
      || (returnTo === '/admin' && user.role === 'admin');
    const redirect = safeReturnTo ? returnTo : defaultRoute;
    res.json({ success: true, message: 'You are signed in.', redirect });
  } catch (error) {
    handleDatabaseError(res, error);
  }
});

app.get('/api/me', isAuthenticated, (req, res) => {
  res.json({ success: true, user: req.session.user });
});

app.post('/logout', (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      console.error('Session logout failed:', error.code || 'SESSION_ERROR');
      return res.redirect('/dashboard');
    }
    res.clearCookie('connect.sid', { httpOnly: true, sameSite: 'lax' });
    res.redirect('/');
  });
});

app.listen(PORT, () => {
  console.log(`Intercity Bus Reservation System is running at http://localhost:${PORT}`);
});
