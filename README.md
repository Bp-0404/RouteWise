# Intercity Bus Reservation System

A beginner-friendly college DBMS project built with HTML, CSS, vanilla JavaScript, Node.js, Express, and MySQL 8.

## Project structure

- `server.js` — Express routes for the homepage, registration and login, bus search, reservations, and admin tools.
- `config/db.js` — MySQL connection pool.
- `views/` — homepage, account pages, seat selection, booking confirmation, and admin dashboard.
- `public/css/style.css` — shared blue-and-white styles.
- `public/js/` — browser code for search, authentication, reservations, and admin pages.
- `database/schema.sql` — legacy reference schema; it does not match the existing live database.
- `database/README.md` — database table and relationship guide.
- `.env.example` — environment variable template; it contains no real password.

## Set up on Windows

1. Install Node.js and MySQL 8 if they are not already installed.
2. Open this folder in VS Code and open its terminal.
3. Install the packages:

   ```bash
   npm install
   ```

4. Copy `.env.example` to `.env`. In PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

5. Edit `.env` locally. Enter your MySQL password in `DB_PASSWORD` and replace `SESSION_SECRET` with a long random value. Do not commit or share `.env`.
6. The existing `intercity_bus_db` database is used directly. Do not run `database/schema.sql` against it; that file describes a different, older table design.
7. Start the app:

   ```bash
   npm start
   ```

8. Open [http://localhost:3000](http://localhost:3000). Visit `/test-db` to check the MySQL connection.

## Admin account

Register an account through the site, then assign the admin role to that account in MySQL Workbench:

```sql
UPDATE users
SET role = 'admin'
WHERE email = 'your-email@example.com';
```

Log out and sign in again. Admin accounts open `/admin`; regular accounts do not have access to the admin dashboard or its APIs.

## Current project scope

The app includes account registration and login, route/date search, seat selection, printable booking tickets, a profile and booking history, and admin screens for users, buses, routes, trips, and bookings. The current unique key also reserves a cancelled seat number for its original trip, so cancellation records the status but does not make that seat reusable. Admin deletion is unavailable.

## Check the application

1. Run `npm start` and leave the terminal open.
2. Open [the homepage](http://localhost:3000) and search a route and date with scheduled trips.
3. Choose **View Seats**, select seats, and check the displayed total.
4. Log in and confirm a booking when you intend to create a real record. The ticket can be printed from its confirmation page.
5. Open **Dashboard** to see the profile and booking history. An admin account can open **Admin dashboard** to manage routes, buses and trips and view users and bookings.
