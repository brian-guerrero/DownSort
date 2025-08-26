#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const root = path.resolve(process.cwd());
const svgPath = path.join(root, 'icons', 'downsort.svg');
const outDir = path.join(root, 'icons');
const sizes = [16, 32, 48, 64, 96, 128, 256];

(async () => {
    if (!fs.existsSync(svgPath)) {
        console.error('SVG not found:', svgPath);
        process.exit(1);
    }
    await Promise.all(sizes.map(async s => {
        const out = path.join(outDir, `downsort-${s}.png`);
        await sharp(svgPath).resize(s, s, { fit: 'contain' }).png({ compressionLevel: 9 }).toFile(out);
        console.log('Generated', out);
    }));
})();
