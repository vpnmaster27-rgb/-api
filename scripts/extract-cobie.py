"""Read-only COBie extraction. Never saves or changes the source workbook."""
import hashlib
import json
import sys
import warnings
from pathlib import Path
import openpyxl

warnings.filterwarnings('ignore', category=UserWarning, module='openpyxl')
source = Path(sys.argv[1])
destination = Path(sys.argv[2])
workbook = openpyxl.load_workbook(source, read_only=True, data_only=True)
result = {'sourceFile': source.name, 'sha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'sheets': {}}
for name in ['Floor', 'Space', 'AssetCategory', 'AssetModel', 'Asset']:
    rows = list(workbook[name].iter_rows(values_only=True))
    headers = [str(value).strip() if value is not None else '' for value in rows[0]]
    result['sheets'][name] = [dict(zip(headers, row), sourceRow=index)
        for index, row in enumerate(rows[2:], 3)
        if any(value is not None and str(value).strip() for value in row)]
workbook.close()
destination.write_text(json.dumps(result, ensure_ascii=False, default=str), encoding='utf-8')
print(json.dumps({'counts': {key: len(value) for key,value in result['sheets'].items()}}, ensure_ascii=False))
