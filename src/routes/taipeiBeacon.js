import { createHash, timingSafeEqual } from 'node:crypto';
import { parseBeaconEvent } from '../taipeiBeacon.js';
import { receiveStationSignal } from '../sensorDispatch.js';

// The notifier supports URL configuration only. Store the one-way verifier,
// never the receiver capability or the admin/control credentials.
const deployedDigest = process.env.RENDER_SERVICE_ID === 'srv-dc2hq1k0916s73a630b0'
  ? '8db76e6e8c8ff1516d665faf1f8e44b0ccf2de2263c0ea1624e4b204030ebba7' : '';

export function beaconReceiver(transaction, digest = process.env.TAIPEI_BEACON_URL_SHA256 ?? deployedDigest) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const token = req.params.token;
    if (!/^[a-f0-9]{64}$/i.test(digest)) return res.status(503).json({error:'receiver_disabled'});
    if (!/^[a-f0-9]{64}$/.test(token) ||
        !timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(digest,'hex')))
      return res.status(401).json({error:'unauthorized'});
    const event = parseBeaconEvent(req.body);
    if (event.error) return res.status(400).json(event);
    if (event.ignored) return res.json({ok:true, ...event});
    try {
      const result = await transaction(conn => receiveStationSignal(conn, event));
      res.json({ok:true, result});
    } catch (error) {
      if (error.status === 409) return res.status(409).json({error:'event_conflict'});
      next(error);
    }
  };
}
