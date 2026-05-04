import json, os

files = [f for f in os.listdir('session_data') if f.startswith('inventory_') and f.endswith('.json')]
if files:
    with open(os.path.join('session_data', files[0])) as f:
        data = json.load(f)
        switches = data['sheets'].get('Switches', [])
        for i, s in enumerate(switches[:5]):
            print(f"Row {i}: Model name='{s.get('Model name')}', Model ID='{s.get('Model ID')}', Serial number='{s.get('Serial number')}'")
else:
    print("No inventory files found")
