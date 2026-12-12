# Blender: Artesão tab (client link and Twinmotion export)

`artesao_client_link.py` adds an **Artesão** tab to Blender's sidebar with one
button that turns the open model into a private client link.

## Use it

1. In Blender, press **N** and open the **Artesão** tab.
2. Type the name the client should see (for example *Walnut coffee table*).
   Leave *Selected objects only* off to send every visible mesh.
3. Press **Create client link**. Check the size it shows (W × D × H in inches)
   against the real piece, then press **Create link**.
4. Wait for "Link copied" in the panel (a minute or two). Paste the link into
   your message to the client.

Take a link down from the 3D Share app (**Open 3D Share** in the same tab).

## What the button does

- Exports the visible meshes (or the selection) as a GLB: modifiers applied,
  Y-up, materials on, no cameras or lights.
- Exports at real size. Blender's glTF export ignores
  *Scene > Units > Unit Scale*, so a scene set to Unit Scale 10 used to come
  out ten times too small. The add-on multiplies that back in, so the size in
  the N panel is the size the client sees.
- Starts the 3D Share app if it is not running and sends it the file. The app
  writes the Mapping node (grain scale) into the UVs, leaves the occlusion map
  out of the iPhone file, and gives plain colours such as brass the UVs the
  iPhone file needs.
- The app caps textures at 1024 pixels and compresses the iPhone file, so a
  new link stays small enough for a phone. A dense carving (a sculpted crest,
  for example) is simplified there too, only as far as a phone needs, and only
  when the mesh itself is what makes the file too large. The open Blender
  scene is not changed. That happens in the app folder, not in this add-on.
- Shows progress in the status bar, then copies the link.

## Export for Twinmotion

The **Twinmotion** panel in the same Artesão tab has **Export for Twinmotion**.

1. Press **Export for Twinmotion**. A file dialog opens, already set to
   `<blend name> - Twinmotion.fbx` next to the .blend (the Desktop if the file
   is not saved yet). Press **Export FBX**.
2. The panel shows the saved file and its size in inches. **Open folder**
   shows it in File Explorer.
3. In Twinmotion, import the FBX with Up axis and Unit conversion on Auto.
   Then set coat, sheen and normal strength on the wood material yourself.

What it does:

- Uses the same parts as the client link: every visible mesh, or only the
  selection when *Selected objects only* is ticked.
- Works on temporary copies, so the open scene, its UVs and its materials are
  not changed.
- Applies modifiers (Bevel, Smooth by Angle) on the copies.
- Writes real size. The copies are scaled by *Scene > Units > Unit Scale* so
  the geometry is in meters, and the FBX is written with Apply Unit and
  FBX Units Scale, Z-up. Object scales stay 1.
- Bakes the Grain Mapping node (scale, rotation, offset) into the UVs of the
  copies, face by face for each material.
- On the copied materials, connects the colour, normal and roughness pictures
  straight to the Principled BSDF. When roughness comes from one channel of a
  packed map (the green channel of the walnut occlusion-roughness map), it
  saves a grey copy of that channel as the roughness picture.
- Embeds the textures in the FBX and also copies them to a
  `<name> - Twinmotion.fbm` folder beside it.

Coat, sheen and normal strength are not carried by FBX. The panel lists the
values the material uses so they can be set again in Twinmotion.

## Install

Copy `artesao_client_link.py` to
`%APPDATA%\Blender Foundation\Blender\5.2\scripts\addons\`, then in
Blender: **Edit > Preferences > Add-ons**, search *Artesão*, tick it.
Or use **Install from Disk** on the same page.

`artesao_enable_client_link.py` is optional. Copied to
`%APPDATA%\Blender Foundation\Blender\5.2\scripts\startup\`, it switches
the add-on back on at start-up if Blender ever saves its preferences without it.

From a script:

```
blender --background --python-expr "import bpy; bpy.ops.preferences.addon_enable(module='artesao_client_link'); bpy.ops.wm.save_userpref()"
```

For scripted use, `artesao_client_link.create_link_blocking(bpy.context, "Name")`
runs the whole job and returns the size and the finished job.
