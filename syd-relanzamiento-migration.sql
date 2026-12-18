-- 2026-12-18: relanzamiento. Cuentas de prueba marcadas y apuestas de mayo que nunca se liquidaron, devueltas.
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE users SET is_test = TRUE WHERE email LIKE '%@bert.com';
ALTER TABLE wish_trades DROP CONSTRAINT IF EXISTS wish_trades_status_check;
ALTER TABLE wish_trades ADD CONSTRAINT wish_trades_status_check CHECK (status IN ('open','won','lost','void'));
WITH v AS (UPDATE wish_trades SET status='void', settled_at=NOW() WHERE status='open' AND trade_date < CURRENT_DATE - 7 RETURNING id, user_id, bet_amount),
     l AS (INSERT INTO bertcoin_transactions (user_id, amount, reason, ref_id) SELECT user_id, bet_amount, 'wish_trade_refund', id FROM v)
UPDATE users u SET bertcoins = bertcoins + s.t FROM (SELECT user_id, SUM(bet_amount) t FROM v GROUP BY 1) s WHERE u.id = s.user_id;
COMMIT;
