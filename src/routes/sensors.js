import { stationEquipment, stationPoint } from '../taipeiBeacon.js';
import { Router } from 'express';
import { requireSession } from '../authSessions.js';
import { withDispatchTransaction } from '../db.js';
import { approveStation, isTestOperator, sensorAction, sensorOverview, testEquipment } from '../sensorDispatch.js';

import {readCache} from '../readCache.js';

export const sensorsRouter = Router();
sensorsRouter.use('/sensors', requireSession, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST' && !isTestOperator(req.authUser)) return res.status(403).json({ message: '這組測試 API 僅開放指定主管測試帳號。' });
  next();
});
sensorsRouter.get('/sensors/:equipment', async (req, res) => {
  if (req.params.equipment !== testEquipment) return res.status(404).json({ message: '找不到測試設備。' });
  // Check the committed revision inside the same dispatch lock as writes.
  // Only GET is cached. Commands still load and lock the current three orders.
  res.json(await withDispatchTransaction(conn => readCache.value(
    conn, 'sensor-overview:' + testEquipment, ['emergency_tasks'], () => sensorOverview(conn)
  )));
});
sensorsRouter.post('/sensors/:equipment/:sensor/:action', async (req, res, next) => {
  const { equipment, sensor, action } = req.params;
  if (stationPoint(sensor)) {
    if (equipment !== stationEquipment || !['submit','reject','approve'].includes(action))
      return res.status(403).json({ message:'此操作不適用於車站工單。' });
  } else if (equipment !== testEquipment) return res.status(404).json({ message:'找不到設備。' });
  try {
    const result = equipment === stationEquipment && action === 'approve'
      ? await approveStation(withDispatchTransaction, sensor, req.body ?? {}, req.authUser)
      : await withDispatchTransaction(conn => sensorAction(conn, sensor, action, req.body ?? {}, req.authUser));
    res.json(result);
  } catch (error) {
    if (!error.status) return next(error);
    res.status(error.status).json({ message: error.message });
  }
});
