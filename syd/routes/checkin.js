'use strict';
const { Router } = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');

const router = Router();
const DAILY_XP = 10;
const DAILY_COINS = 10;
// El día cambia a medianoche en Madrid, no 24 h después del último bonus.
const TODAY = `(NOW() AT TIME ZONE 'Europe/Madrid')::date`;
const NEXT = `((${TODAY} + 1)::timestamp AT TIME ZONE 'Europe/Madrid')`;

// GET /api/syd/daily-checkin — estado sin modificar nada
router.get('/', requireAuth, async (req, res) => {
  try {
    const { rows: [r] } = await db.query(
      `SELECT EXISTS (SELECT 1 FROM daily_checkins WHERE user_id=$1 AND checked_date=${TODAY}) AS done, ${NEXT} AS next_at`,
      [req.user.id]
    );
    res.json(r);
  } catch (err) {
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/syd/daily-checkin
router.post('/', requireAuth, async (req, res) => {
  const userId = req.user.id;
  try {
    // El índice único (user_id, checked_date) evita el doble bonus con dos clics a la vez.
    const { rows: [ins] } = await db.query(
      `INSERT INTO daily_checkins (user_id, checked_date) VALUES ($1, ${TODAY})
       ON CONFLICT (user_id, checked_date) DO NOTHING RETURNING id, ${NEXT} AS next_at`,
      [userId]
    );
    if (!ins) {
      const { rows: [r] } = await db.query(`SELECT ${NEXT} AS next_at`);
      return res.json({ xp_earned: 0, already_done: true, next_at: r.next_at });
    }
    const checkinId = ins.id;

    const { rows: [uc] } = await db.query(
      `SELECT CASE WHEN last_checkin_date = ${TODAY} - 1 THEN COALESCE(streak, 0) + 1 ELSE 1 END AS streak FROM users WHERE id=$1`, [userId]
    );
    const newStreak = uc.streak;

    await db.query(
      `UPDATE users SET xp=xp+$1, bertcoins=bertcoins+$2, streak=$3, last_checkin_date=${TODAY} WHERE id=$4`,
      [DAILY_XP, DAILY_COINS, newStreak, userId]
    );
    await db.query(
      `INSERT INTO bertcoin_transactions (user_id, amount, reason, ref_id)
       VALUES ($1, $2, 'daily_checkin', $3)`,
      [userId, DAILY_COINS, checkinId]
    );

    // Referral bonus: solo en el primer checkin (streak=1) si el usuario fue referido
    let referralBonus = false;
    if (newStreak === 1) {
      const { rows: [u] } = await db.query(
        'SELECT referred_by FROM users WHERE id=$1', [userId]
      );
      if (u?.referred_by) {
        // Verificar que el bonus no se haya dado ya
        const { rows: alreadyBonused } = await db.query(
          `SELECT id FROM bertcoin_transactions
           WHERE user_id=$1 AND reason='referral_bonus' LIMIT 1`,
          [userId]
        );
        if (!alreadyBonused.length) {
          const REFERRAL_BONUS = 50;
          // +50 BRT al nuevo usuario
          await db.query(
            'UPDATE users SET bertcoins=bertcoins+$1 WHERE id=$2',
            [REFERRAL_BONUS, userId]
          );
          await db.query(
            `INSERT INTO bertcoin_transactions (user_id, amount, reason, ref_id)
             VALUES ($1, $2, 'referral_bonus', $3)`,
            [userId, REFERRAL_BONUS, u.referred_by]
          );
          // +50 BRT al referrer
          await db.query(
            'UPDATE users SET bertcoins=bertcoins+$1 WHERE id=$2',
            [REFERRAL_BONUS, u.referred_by]
          );
          await db.query(
            `INSERT INTO bertcoin_transactions (user_id, amount, reason, ref_id)
             VALUES ($1, $2, 'referral_reward', $3)`,
            [u.referred_by, REFERRAL_BONUS, userId]
          );
          referralBonus = true;
        }
      }
    }

    res.json({ xp_earned: DAILY_XP, coins_earned: DAILY_COINS, streak: newStreak, already_done: false, next_at: ins.next_at, referral_bonus: referralBonus });
  } catch (err) {
    console.error('[syd] checkin error:', err.message);
    res.status(500).json({ error: 'Error interno' });
  }
});

module.exports = router;
