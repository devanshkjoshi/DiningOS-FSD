from pathlib import Path
import re

p = Path("assets/js/login.js")
lines = p.read_text().splitlines()
lines[0] = 'const API_BASE = "http://localhost:8080/api";'
p.write_text("\n".join(lines) + "\n")

p = Path("super-admin.html")
content = p.read_text()
content = re.sub(
    r'const API\s*=\s*["\'][^"\']*["\'];',
    'const API="http://localhost:8080/api";',
    content
)
p.write_text(content)

print("Both files updated.")
