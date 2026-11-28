ALTER TABLE app_user ADD COLUMN personnel_code text UNIQUE CHECK (btrim(personnel_code) <> '');

-- Import only legacy numbers that agree across all of a user's appointments
-- and are not recorded for any other user.
WITH legacy AS (
  SELECT user_id, btrim(personnel) AS code
  FROM contract_member WHERE nullif(btrim(personnel), '') IS NOT NULL
), unambiguous AS (
  SELECT user_id, min(code) AS code FROM legacy GROUP BY user_id HAVING count(DISTINCT code) = 1
)
UPDATE app_user u SET personnel_code = a.code
FROM unambiguous a WHERE a.user_id = u.id
AND NOT EXISTS (SELECT 1 FROM legacy l WHERE l.code = a.code AND l.user_id <> u.id);
