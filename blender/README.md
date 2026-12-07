# Blender: Create client link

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
- Shows progress in the status bar, then copies the link.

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
