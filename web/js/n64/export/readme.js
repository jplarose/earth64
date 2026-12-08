// The README.md that goes into the editable export's ZIP (export/index.js).
export function readmeText({ name, stats, notes, worldScale, blenderScale = 100 }) {
  const n = (v) => Number(v).toLocaleString('en-US');
  return `# ${name}: Earth 64 level, editable

Made by Earth 64 (https://github.com/supermochi64/earth64). These files are the level as editable assets
for **Blender + Fast64**, the usual way to build custom Super Mario 64 levels for the decomp
(n64decomp/sm64) and **HackerSM64**. Nothing in this folder comes from Nintendo's game.

| | |
|---|---|
| meshes | ${n(stats.meshes)} (${n(stats.triangles)} triangles) |
| collision | ${n(stats.collisionTriangles)} triangles |
| materials / textures | ${n(stats.materials)} / ${n(stats.textures)} (${(stats.textureBytes / 1048576).toFixed(2)} MB as N64 textures) |
| objects | ${n(stats.objects)} + Mario's start, ${n(stats.waterBoxes)} water boxes |
| size | +-${n(stats.extent)} SM64 units (1 unit = ${(stats.metersPerUnit * 100).toFixed(2)} cm) |

## Files

- \`level.gltf\` + \`level.bin\`: the geometry (glTF 2.0; opens in Blender and most 3D tools).
  One mesh per map chunk, collision meshes (\`col_*\`), and empties for Mario's start, objects and water.
- \`textures/\`: every texture as PNG. Paint over them freely; keep their sizes (N64 texture memory is 4 KB).
- \`level.json\`: what glTF can't hold (N64 material settings, objects, area settings).
- \`fast64_setup.py\`: turns all of it into a Fast64 level inside Blender.

## 1. Open it in Blender

1. Install Blender and the Fast64 add-on (https://github.com/Fast-64/fast64), and enable it.
2. Unzip this folder somewhere permanent (the .blend refers to the PNGs here).
3. In Blender: **File > New > General**, delete the default cube, open the **Scripting** tab,
   **Open** \`fast64_setup.py\` and press **Run Script**. Or from a shell:

   \`\`\`sh
   blender --background --python fast64_setup.py      # writes level.blend next to it
   \`\`\`

You get:

- \`E64 Level Root\` (Fast64 *Level Root*) with \`E64 Area 1\` (*Area Root*) under it; sky colour, fog
  colour/range, music and terrain sound are set on them.
- Collections per kind: ground, buildings, vegetation, water, props, cars, signs, ...; every mesh has
  Fast64 F3D materials (vertex-coloured textures, lighting baked into the vertex colours) and
  *Ignore Collision*.
- \`E64 collision\`: the collision meshes (*Ignore Render*), split by kind (ground, walls, roofs, ...), so
  you can edit what Mario stands on separately from what you see. Change a surface type on their
  material (Fast64 > collision type).
- \`E64 objects\`: Mario's start, coins, red coins, stars, 1-ups (Fast64 *Object* with the decomp's
  model and behaviour), water boxes.

## 2. Edit

Everything is ordinary Blender data: move, delete, model, repaint. Keep in mind:

- Blender scale: 1 Blender metre = ${n(blenderScale)} SM64 units (Fast64's *Blender To SM64 Scale* is set to ${n(blenderScale)}).
- If you change the visible ground, change \`col_ground\` the same way (or delete it and remove
  *Ignore Collision* from your new ground meshes).
- Vertex colours carry the light and shade: keep the \`Col\` and \`Alpha\` colour layers.
- Fast64 converts the PNGs back to their N64 format (CI8, CI4, RGBA16 ... as set on each material).

## 3. Build it into a game

Use Fast64's **SM64 > Level** exporter (pick your decomp folder, a level name, e.g. replace
\`bob\`), then build the decomp / HackerSM64 as usual.

This level is bigger than a vanilla course:

${notes.map((x) => `- ${x}`).join('\n')}
- Use HackerSM64 (https://github.com/HackerN64/HackerSM64) with the Expansion Pak memory (on by default
  there). ${worldScale > 1 ? `Set \`WORLD_SCALE\` to ${worldScale}.` : 'The level fits vanilla bounds.'}
- If the level does not fit in memory, delete chunks you don't need, simplify meshes (Decimate modifier,
  then apply it) or merge materials that share a texture. Re-exporting from Earth 64 with fewer
  triangles or ground tiles (command line: \`--export-max-tris\`, \`--export-tiles\`) also works.

What the editable export leaves out (it needs Earth 64's own engine): the streamed far-away level of
detail, the sky panorama, the radar map and the drivable cars (their spots are \`car_spot_*\` empties).
`;
}
