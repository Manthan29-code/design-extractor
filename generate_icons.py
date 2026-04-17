#!/usr/bin/env python3
"""Generate simple placeholder icons for the extension."""
import os

os.makedirs('/home/claude/design-extractor/icons', exist_ok=True)

# Simple SVG icon template
def make_svg(size):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">
  <rect width="{size}" height="{size}" rx="{size//5}" fill="#7c3aed"/>
  <text x="50%" y="55%" font-size="{size//2}" text-anchor="middle" dominant-baseline="middle" fill="white">🔍</text>
</svg>'''

# Write PNGs using only stdlib — create minimal valid PNG via canvas trick
# Since we can't use PIL easily, we write SVG files and rename them as reference
for size in [16, 48, 128]:
    svg_path = f'/home/claude/design-extractor/icons/icon{size}.svg'
    with open(svg_path, 'w') as f:
        f.write(make_svg(size))
    print(f'Created {svg_path}')

print("Icons created as SVG. For production, convert to PNG.")
print("For dev/testing, Chrome accepts SVG icons too.")
