-- Optional sample data for the existing intercity_bus_db schema.
-- Run once in MySQL Workbench. Existing rows are kept unchanged.
USE intercity_bus_db;
START TRANSACTION;

INSERT INTO buses (operator_name, bus_number, bus_type, total_seats)
SELECT s.name, s.number, s.type, s.capacity
FROM (
  SELECT 'Sunrise Travels' AS name, 'RW-DEMO-101' AS number, 'AC Sleeper' AS type, 36 AS capacity
  UNION ALL SELECT 'Greenline Deluxe', 'RW-DEMO-102', 'Non-AC Seater', 42
  UNION ALL SELECT 'Metro Voyager', 'RW-DEMO-103', 'AC Sleeper', 40
  UNION ALL SELECT 'Silver Star', 'RW-DEMO-104', 'AC Sleeper', 38
  UNION ALL SELECT 'Coastal Express', 'RW-DEMO-105', 'AC Sleeper', 44
  UNION ALL SELECT 'Golden Arrow', 'RW-DEMO-106', 'Non-AC Seater', 45
) s
LEFT JOIN buses b ON b.bus_number = s.number
WHERE b.bus_id IS NULL;

INSERT INTO routes (source_city, destination_city, distance_km, base_fare)
SELECT s.src, s.dst, s.km, s.fare
FROM (
  SELECT 'Bengaluru' AS src, 'Chennai' AS dst, 346 AS km, 850 AS fare
  UNION ALL SELECT 'Mysuru', 'Bengaluru', 145, 400
  UNION ALL SELECT 'Chennai', 'Hyderabad', 630, 1250
  UNION ALL SELECT 'Hyderabad', 'Bengaluru', 570, 1100
  UNION ALL SELECT 'Bengaluru', 'Kochi', 550, 950
  UNION ALL SELECT 'Mumbai', 'Pune', 150, 550
) s
LEFT JOIN routes r ON r.source_city = s.src AND r.destination_city = s.dst
WHERE r.route_id IS NULL;

INSERT INTO trips (bus_id, route_id, departure_time, available_seats, status)
SELECT b.bus_id, r.route_id, s.departure, b.total_seats, 'SCHEDULED'
FROM (
  SELECT 'RW-DEMO-101' AS number, 'Bengaluru' AS src, 'Chennai' AS dst, '2026-12-21 08:00:00' AS departure
  UNION ALL SELECT 'RW-DEMO-102', 'Mysuru', 'Bengaluru', '2026-12-21 10:15:00'
  UNION ALL SELECT 'RW-DEMO-103', 'Chennai', 'Hyderabad', '2026-12-22 21:30:00'
  UNION ALL SELECT 'RW-DEMO-104', 'Hyderabad', 'Bengaluru', '2026-12-23 20:45:00'
  UNION ALL SELECT 'RW-DEMO-105', 'Bengaluru', 'Kochi', '2026-12-24 18:00:00'
  UNION ALL SELECT 'RW-DEMO-106', 'Mumbai', 'Pune', '2026-12-25 09:00:00'
) s
JOIN buses b ON b.bus_number = s.number
JOIN routes r ON r.source_city = s.src AND r.destination_city = s.dst
LEFT JOIN trips t ON t.bus_id = b.bus_id AND t.route_id = r.route_id AND t.departure_time = s.departure
WHERE t.trip_id IS NULL;

COMMIT;

-- Show the new trips. Existing route fares are retained if a route already existed.
SELECT b.operator_name, r.source_city, r.destination_city,
       t.departure_time, r.base_fare, t.available_seats
FROM trips t
JOIN buses b ON b.bus_id = t.bus_id
JOIN routes r ON r.route_id = t.route_id
WHERE b.bus_number IN ('RW-DEMO-101', 'RW-DEMO-102', 'RW-DEMO-103',
                       'RW-DEMO-104', 'RW-DEMO-105', 'RW-DEMO-106')
ORDER BY t.departure_time;
