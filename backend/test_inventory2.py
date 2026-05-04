import json, os

files = [f for f in os.listdir('session_data') if f.startswith('inventory_') and f.endswith('.json')]
if files:
    with open(os.path.join('session_data', files[0])) as f:
        data = json.load(f)
        switches = data['sheets'].get('Switches', [])
        for i, s in enumerate(switches):
            model_name = str(s.get('Model name', ''))
            # Serial numbers are typically 11 alphanumeric characters like FOC...
            if len(model_name) > 8 and any(c.isdigit() for c in model_name) and not 'C9' in model_name.upper():
                print(f"Row {i}: Model name='{model_name}', Model ID='{s.get('Model ID')}', Serial number='{s.get('Serial number')}'")
else:
    print("No inventory files found")
