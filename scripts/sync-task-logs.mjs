import {syncCompletedTaskLogs} from '../src/taskLogSync.js';
import {shutdown} from '../src/db.js';
try{const result=await syncCompletedTaskLogs();if(!result)process.exitCode=1;else console.log(JSON.stringify(result));}
finally{await shutdown();}
