# Artesão: Create client link
#
# One button in Blender's sidebar (N panel, "Artesão" tab) that exports the
# piece at its real size, sends it to the Artesão 3D Share app on this PC, and
# copies the private client link.
#
# Install: Edit > Preferences > Add-ons > Install from Disk, pick this file,
# and tick it. See blender/README.md.

bl_info = {
    "name": "Artesão: Create client link",
    "author": "Artesão Fine Furniture",
    "version": (1, 2, 0),
    "blender": (4, 2, 0),
    "location": "3D Viewport > Sidebar (N) > Artesão",
    "description": "Export the piece at real size and make a private 3D / AR link for a client",
    "category": "Import-Export",
}

import json
import os
import struct
import sys
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

import bpy
from mathutils import Matrix, Vector

SERVER = "http://127.0.0.1:47321"
DEFAULT_APP_FOLDER = os.path.join(os.path.expanduser("~"), "Documents", "artesao-3d-models")
WORK_DIR = os.path.join(tempfile.gettempdir(), "artesao-blender")
POLL_SECONDS = 1.5
START_TIMEOUT = 45
JOB_TIMEOUT = 15 * 60


# ---------------------------------------------------------------- helpers

def app_folder():
    try:
        prefs = bpy.context.preferences.addons[__name__].preferences
        if prefs.app_folder:
            return bpy.path.abspath(prefs.app_folder)
    except (KeyError, AttributeError):
        pass
    return DEFAULT_APP_FOLDER


def pieces_to_export(context, selected_only):
    if selected_only:
        objects = [o for o in context.selected_objects if o.type == "MESH"]
    else:
        objects = [o for o in context.view_layer.objects if o.type == "MESH" and o.visible_get()]
    return objects


def real_size_cm(context, objects):
    """Width (X), depth (Y), height (Z) in cm, after modifiers and Unit Scale."""
    depsgraph = context.evaluated_depsgraph_get()
    lo = Vector((float("inf"),) * 3)
    hi = Vector((float("-inf"),) * 3)
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        for corner in evaluated.bound_box:
            point = evaluated.matrix_world @ Vector(corner)
            for axis in range(3):
                lo[axis] = min(lo[axis], point[axis])
                hi[axis] = max(hi[axis], point[axis])
    unit = context.scene.unit_settings.scale_length or 1.0
    return tuple((hi[axis] - lo[axis]) * unit * 100.0 for axis in range(3))


def size_text(size):
    wide, deep, tall = size
    return f"{wide / 2.54:.2f} × {deep / 2.54:.2f} × {tall / 2.54:.2f} in (W × D × H)"


def size_looks_wrong(size):
    longest = max(size)
    return longest < 5 or longest > 1000


def scale_glb(path, factor):
    """Wrap every scene in one node scaled by factor. Blender's glTF export
    ignores Scene > Units > Unit Scale, so a scene set to Unit Scale 10 comes
    out ten times too small without this."""
    if abs(factor - 1.0) < 1e-9:
        return
    with open(path, "rb") as handle:
        data = handle.read()
    magic, version, _ = struct.unpack_from("<III", data, 0)
    json_length, json_type = struct.unpack_from("<II", data, 12)
    if magic != 0x46546C67 or json_type != 0x4E4F534A:
        raise RuntimeError("The exported file is not a GLB.")
    document = json.loads(data[20:20 + json_length].decode("utf-8"))
    rest = data[20 + json_length:]
    nodes = document.setdefault("nodes", [])
    for scene in document.get("scenes", []):
        nodes.append({
            "name": "Artesao real size",
            "scale": [factor, factor, factor],
            "children": scene.get("nodes", []),
        })
        scene["nodes"] = [len(nodes) - 1]
    encoded = json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    encoded += b" " * ((4 - len(encoded) % 4) % 4)
    header = struct.pack("<III", magic, version, 12 + 8 + len(encoded) + len(rest))
    with open(path, "wb") as handle:
        handle.write(header + struct.pack("<II", len(encoded), 0x4E4F534A) + encoded + rest)


def export_glb(context, objects, name):
    os.makedirs(WORK_DIR, exist_ok=True)
    for old in os.listdir(WORK_DIR):
        try:
            os.remove(os.path.join(WORK_DIR, old))
        except OSError:
            pass
    safe = "".join(ch if ch.isalnum() or ch in " -_" else "_" for ch in name).strip() or "piece"
    path = os.path.join(WORK_DIR, f"{safe}.glb")

    view_layer = context.view_layer
    before_selected = [o for o in view_layer.objects if o.select_get()]
    before_active = view_layer.objects.active
    try:
        for obj in before_selected:
            obj.select_set(False)
        for obj in objects:
            obj.select_set(True)
        view_layer.objects.active = objects[0]
        wanted = {
            "filepath": path,
            "export_format": "GLB",
            "use_selection": True,
            "export_apply": True,          # apply modifiers
            "export_yup": True,
            "export_materials": "EXPORT",
            "export_cameras": False,
            "export_lights": False,
            "export_animations": False,
            "export_extras": False,
            "export_texcoords": True,
            "export_normals": True,
            "export_image_format": "AUTO",
            "check_existing": False,
        }
        known = bpy.ops.export_scene.gltf.get_rna_type().properties.keys()
        options = {key: value for key, value in wanted.items() if key in known}
        if context.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        result = bpy.ops.export_scene.gltf(**options)
        if "FINISHED" not in result or not os.path.exists(path):
            raise RuntimeError("Blender could not export the piece.")
    finally:
        for obj in view_layer.objects:
            obj.select_set(obj in before_selected)
        view_layer.objects.active = before_active

    scale_glb(path, context.scene.unit_settings.scale_length or 1.0)
    return path


def http_json(method, route, body=None, timeout=20):
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["content-type"] = "application/json"
    request = urllib.request.Request(SERVER + route, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read().decode("utf-8")).get("error")
        except Exception:
            message = None
        raise RuntimeError(message or f"The 3D Share app answered with an error ({error.code}).")


def server_running():
    try:
        return bool(http_json("GET", "/api/health", timeout=3).get("ok"))
    except Exception:
        return False


def start_server():
    launcher = os.path.join(app_folder(), "client-share", "launch.bat")
    if not os.path.exists(launcher):
        raise RuntimeError(
            "Could not find the Artesão 3D Share app. In the add-on preferences, "
            "set the app folder (the artesao-3d-models folder)."
        )
    subprocess.Popen(
        ["cmd.exe", "/c", "start", "Artesão 3D Share", "/min", launcher, "--no-open"],
        cwd=os.path.dirname(launcher),
    )
    deadline = time.time() + START_TIMEOUT
    while time.time() < deadline:
        if server_running():
            return
        time.sleep(1)
    raise RuntimeError("The 3D Share app did not start. Open it from the desktop shortcut and try again.")


def publish(path, name, progress=lambda text: None):
    """Send the GLB to the share app and wait for the link. Runs off the UI thread."""
    if not server_running():
        progress("Starting the 3D Share app…")
        start_server()
    status = http_json("GET", "/api/status")
    if not status.get("ready"):
        problems = status.get("problems") or ["The 3D Share app is not set up yet."]
        raise RuntimeError(problems[0])
    progress("Sending the piece…")
    job_id = http_json("POST", "/api/jobs", {"path": path, "name": name, "units": "m", "up": "y"}, timeout=60)["id"]
    deadline = time.time() + JOB_TIMEOUT
    while time.time() < deadline:
        job = http_json("GET", f"/api/jobs/{job_id}")
        if job.get("state") == "done":
            return job
        if job.get("state") == "error":
            raise RuntimeError(job.get("error") or "The link could not be created.")
        progress(job.get("step") or "Working…")
        time.sleep(POLL_SECONDS)
    raise RuntimeError("This is taking too long. Check the 3D Share window for the link.")


def create_link_blocking(context, name, selected_only=False):
    """The whole job in one call, for scripts and testing (blender --background)."""
    objects = pieces_to_export(context, selected_only)
    if not objects:
        raise RuntimeError("There is no visible mesh to export.")
    size = real_size_cm(context, objects)
    print("Artesão: real size", size_text(size))
    path = export_glb(context, objects, name)
    last = {"text": None}

    def progress(text):
        if text != last["text"]:
            last["text"] = text
            print("Artesão:", text)

    job = publish(path, name, progress=progress)
    return size, job


# ---------------------------------------------------------------- Twinmotion

TWINMOTION_NOTE = (
    "In Twinmotion, set coat, sheen and normal strength on the material yourself. "
    "FBX does not carry them."
)


def twinmotion_default_path():
    """'<name> - Twinmotion.fbx' next to the .blend, or on the Desktop if unsaved."""
    blend = bpy.data.filepath
    if blend:
        folder = os.path.dirname(blend)
        stem = os.path.splitext(os.path.basename(blend))[0]
    else:
        folder = os.path.join(os.path.expanduser("~"), "Desktop")
        stem = "Untitled"
    return os.path.join(folder, f"{stem} - Twinmotion.fbx")


def _socket_source(socket):
    if socket is None or not socket.is_linked:
        return None, None
    link = socket.links[0]
    return link.from_node, link.from_socket


def _principled(material):
    if not material or not material.node_tree:
        return None
    output = next((n for n in material.node_tree.nodes
                   if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
    node, _ = _socket_source(output.inputs["Surface"]) if output else (None, None)
    if node is not None and node.type == "BSDF_PRINCIPLED":
        return node
    return next((n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)


def _image_behind(node, socket_name="Color", depth=0):
    """Follow a socket back through Separate Color and similar to an Image Texture."""
    if node is None or depth > 6:
        return None, None
    if node.type == "TEX_IMAGE":
        return node, None
    if node.type == "SEPARATE_COLOR":
        image_node, _ = _image_behind(*_socket_source(node.inputs["Color"]), depth + 1)
        channel = {"Red": 0, "Green": 1, "Blue": 2}.get(socket_name)
        return image_node, channel
    for inp in node.inputs:
        if inp.is_linked and inp.type in {"RGBA", "VALUE"}:
            found = _image_behind(*_socket_source(inp), depth + 1)
            if found[0] is not None:
                return found
    return None, None


def _mapping_for(image_node):
    node, _ = _socket_source(image_node.inputs["Vector"]) if image_node else (None, None)
    if node is not None and node.type == "MAPPING":
        return node
    return None


def _uv_map_name(mapping_node):
    if mapping_node is None:
        return ""
    node, _ = _socket_source(mapping_node.inputs["Vector"])
    if node is not None and node.type == "UVMAP":
        return node.uv_map
    return ""


def mapping_transform(mapping_node):
    """(location, rotation euler, scale, supported) of a Mapping node."""
    loc = tuple(mapping_node.inputs["Location"].default_value)
    rot = tuple(mapping_node.inputs["Rotation"].default_value)
    scale = tuple(mapping_node.inputs["Scale"].default_value)
    supported = mapping_node.vector_type == "POINT"
    identity = (
        all(abs(v) < 1e-9 for v in loc)
        and all(abs(v) < 1e-9 for v in rot)
        and all(abs(v - 1.0) < 1e-9 for v in scale)
    )
    return loc, rot, scale, supported, identity


def apply_mapping_to_uv(u, v, loc, rot, scale):
    """Blender Mapping node, Point: scale, then rotate (XYZ Euler), then move."""
    from mathutils import Euler
    p = Vector((u * scale[0], v * scale[1], 0.0))
    p = Euler(rot, "XYZ").to_matrix() @ p
    return p.x + loc[0], p.y + loc[1]


def _material_grain(material):
    """Find the grain Mapping node of a material and the textures it drives."""
    bsdf = _principled(material)
    if bsdf is None:
        return None
    info = {"bsdf": bsdf, "mapping": None, "base": None, "normal": None, "normal_node": None,
            "rough": None, "rough_channel": None}
    base_node, _ = _image_behind(*_socket_source(bsdf.inputs["Base Color"]))
    info["base"] = base_node
    normal_src, _ = _socket_source(bsdf.inputs["Normal"])
    if normal_src is not None and normal_src.type == "NORMAL_MAP":
        info["normal_node"] = normal_src
        info["normal"] = _image_behind(*_socket_source(normal_src.inputs["Color"]))[0]
    elif normal_src is not None and normal_src.type == "TEX_IMAGE":
        info["normal"] = normal_src
    rough_node, rough_socket = _socket_source(bsdf.inputs["Roughness"])
    if rough_node is not None:
        image_node, channel = _image_behind(rough_node, rough_socket.name)
        info["rough"] = image_node
        info["rough_channel"] = channel
    for image_node in (info["base"], info["normal"], info["rough"]):
        mapping = _mapping_for(image_node)
        if mapping is not None:
            info["mapping"] = mapping
            break
    return info


_channel_images = {}


def _channel_image(image, channel, folder):
    """A grey copy of one channel of an image (for example roughness from an ORM map)."""
    key = (image.name, channel)
    if key in _channel_images:
        return _channel_images[key]
    import numpy as np
    width, height = image.size
    pixels = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    pixels = pixels.reshape(-1, 4)
    value = pixels[:, channel]
    out = np.empty_like(pixels)
    out[:, 0] = value
    out[:, 1] = value
    out[:, 2] = value
    out[:, 3] = 1.0
    name = f"{os.path.splitext(image.name)[0]}_{'RGB'[channel]}"
    new = bpy.data.images.new(name, width, height, alpha=False, float_buffer=False)
    new.colorspace_settings.name = "Non-Color"
    new.pixels.foreach_set(out.reshape(-1))
    path = os.path.join(folder, f"{name}.png")
    new.filepath_raw = path
    new.file_format = "PNG"
    new.save()
    _channel_images[key] = new
    return new


def _direct_link(tree, from_socket, to_socket):
    for link in list(to_socket.links):
        tree.links.remove(link)
    tree.links.new(from_socket, to_socket)


def prepare_material_copy(material, notes, temp_folder):
    """Copy a material, wire its textures straight into the Principled BSDF,
    and report the grain mapping to bake into the UVs."""
    copy = material.copy()
    copy.name = f"{material.name} Twinmotion"
    info = _material_grain(copy)
    transform = None
    if info is None:
        return copy, None
    tree = copy.node_tree
    bsdf = info["bsdf"]
    if info["base"] is not None and _socket_source(bsdf.inputs["Base Color"])[0] is not info["base"]:
        _direct_link(tree, info["base"].outputs["Color"], bsdf.inputs["Base Color"])
    if info["normal"] is not None and info["normal_node"] is None:
        # A normal picture wired straight in shows as colour. Add a Normal Map node.
        normal_node = tree.nodes.new("ShaderNodeNormalMap")
        tree.links.new(info["normal"].outputs["Color"], normal_node.inputs["Color"])
        _direct_link(tree, normal_node.outputs["Normal"], bsdf.inputs["Normal"])
    if info["rough"] is not None:
        if info["rough_channel"] is not None:
            grey = _channel_image(info["rough"].image, info["rough_channel"], temp_folder)
            node = tree.nodes.new("ShaderNodeTexImage")
            node.image = grey
            node.label = "Roughness"
            _direct_link(tree, node.outputs["Color"], bsdf.inputs["Roughness"])
        elif _socket_source(bsdf.inputs["Roughness"])[0] is not info["rough"]:
            _direct_link(tree, info["rough"].outputs["Color"], bsdf.inputs["Roughness"])
    mapping = info["mapping"]
    uv_name = ""
    if mapping is not None:
        loc, rot, scale, supported, identity = mapping_transform(mapping)
        uv_name = _uv_map_name(mapping)
        if not supported:
            notes.append(f"{material.name}: the Mapping node is set to {mapping.vector_type.title()}, which cannot be baked. The grain may be off.")
        elif not identity:
            transform = (loc, rot, scale)
        # Point the textures straight at the UVs and drop the Mapping node.
        for image_node in [n for n in tree.nodes if n.type == "TEX_IMAGE"]:
            src, src_socket = _socket_source(image_node.inputs["Vector"])
            if src is mapping:
                before, before_socket = _socket_source(mapping.inputs["Vector"])
                for link in list(image_node.inputs["Vector"].links):
                    tree.links.remove(link)
                if before is not None:
                    tree.links.new(before_socket, image_node.inputs["Vector"])
        tree.nodes.remove(mapping)
    coat = bsdf.inputs.get("Coat Weight")
    sheen = bsdf.inputs.get("Sheen Weight")
    strength = None
    if info["normal_node"] is not None:
        strength = info["normal_node"].inputs["Strength"].default_value
    extras = []
    if coat is not None and coat.default_value > 0:
        extras.append(f"coat {coat.default_value:g}")
    if sheen is not None and sheen.default_value > 0:
        extras.append(f"sheen {sheen.default_value:g}")
    if strength is not None and abs(strength - 1.0) > 1e-6:
        extras.append(f"normal strength {strength:g}")
    if extras:
        notes.append(f"{material.name}: " + ", ".join(extras))
    return copy, (transform, uv_name)


def export_twinmotion(context, objects, filepath):
    """Write an FBX for Twinmotion from temporary copies. The scene is not changed."""
    notes = []
    temp_folder = os.path.join(tempfile.gettempdir(), "artesao-twinmotion")
    os.makedirs(temp_folder, exist_ok=True)
    _channel_images.clear()
    depsgraph = context.evaluated_depsgraph_get()
    unit = context.scene.unit_settings.scale_length or 1.0
    collection = bpy.data.collections.new("Artesao Twinmotion export")
    context.scene.collection.children.link(collection)
    created_objects, created_meshes, created_materials = [], [], []
    view_layer = context.view_layer
    before_selected = [o for o in view_layer.objects if o.select_get()]
    before_active = view_layer.objects.active
    units = context.scene.unit_settings
    before_units = (units.system, units.scale_length)
    baked = 0
    try:
        material_copies = {}
        for obj in objects:
            mesh = bpy.data.meshes.new_from_object(
                obj.evaluated_get(depsgraph), preserve_all_data_layers=True, depsgraph=depsgraph)
            created_meshes.append(mesh)
            if abs(unit - 1.0) > 1e-9:
                mesh.transform(Matrix.Scale(unit, 4))
            new_obj = bpy.data.objects.new(obj.name, mesh)
            new_obj.matrix_world = obj.matrix_world.copy()
            collection.objects.link(new_obj)
            created_objects.append(new_obj)

            # Materials: one export copy each.
            used = {p.material_index for p in mesh.polygons}
            for index, slot in enumerate(mesh.materials):
                if slot is None:
                    continue
                if slot not in material_copies:
                    material_copies[slot] = prepare_material_copy(slot, notes, temp_folder)
                copy, grain = material_copies[slot]
                mesh.materials[index] = copy
                if copy not in created_materials:
                    created_materials.append(copy)
                if grain is None or grain[0] is None or index not in used:
                    continue
                transform, uv_name = grain
                layer = mesh.uv_layers.get(uv_name) if uv_name else None
                layer = layer or mesh.uv_layers.active
                if layer is None:
                    notes.append(f"{obj.name}: no UV map, so the grain scale could not be baked.")
                    continue
                loc, rot, scale = transform
                for poly in mesh.polygons:
                    if poly.material_index != index:
                        continue
                    for loop_index in poly.loop_indices:
                        uv = layer.data[loop_index].uv
                        u, v = apply_mapping_to_uv(uv.x, uv.y, loc, rot, scale)
                        uv.x, uv.y = u, v
                baked += 1

        # FBX: geometry in meters, file unit meters, Z-up. Object scales stay 1.
        units.system = "METRIC"
        units.scale_length = 1.0
        for o in view_layer.objects:
            o.select_set(False)
        for o in created_objects:
            o.select_set(True)
        view_layer.objects.active = created_objects[0]
        wanted = {
            "filepath": filepath,
            "use_selection": True,
            "object_types": {"MESH"},
            "use_mesh_modifiers": False,
            "mesh_smooth_type": "FACE",
            "use_triangles": False,
            "axis_up": "Z",
            "axis_forward": "-Y",
            "apply_unit_scale": True,
            "apply_scale_options": "FBX_SCALE_UNITS",
            "global_scale": 1.0,
            "bake_space_transform": False,
            "path_mode": "COPY",
            "embed_textures": True,
            "bake_anim": False,
            "check_existing": False,
        }
        known = bpy.ops.export_scene.fbx.get_rna_type().properties.keys()
        result = bpy.ops.export_scene.fbx(**{k: v for k, v in wanted.items() if k in known})
        if "FINISHED" not in result or not os.path.exists(filepath):
            raise RuntimeError("Blender could not write the FBX file.")
    finally:
        units.system, units.scale_length = before_units
        for o in created_objects:
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(collection)
        for mesh in created_meshes:
            if mesh.users == 0:
                bpy.data.meshes.remove(mesh)
        for material in created_materials:
            if material.users == 0:
                bpy.data.materials.remove(material)
        for image in _channel_images.values():
            if image.users == 0:
                bpy.data.images.remove(image)
        _channel_images.clear()
        for o in view_layer.objects:
            o.select_set(o in before_selected)
        view_layer.objects.active = before_active
    return {"baked": baked, "notes": notes, "parts": len(objects)}


# ---------------------------------------------------------------- UI

def redraw_sidebars():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                area.tag_redraw()


class ARTESAO_OT_create_client_link(bpy.types.Operator):
    """Export the piece at real size and make a private client link"""

    bl_idname = "artesao.create_client_link"
    bl_label = "Create client link"
    bl_options = {"REGISTER"}

    _timer = None
    _thread = None
    _state = None

    def _prepare(self, context):
        props = context.scene.artesao_link
        self.piece_name = props.client_name.strip()
        if not self.piece_name:
            self.report({"ERROR"}, "Type the name the client should see first, for example: Walnut coffee table.")
            return False
        self.objects = pieces_to_export(context, props.selected_only)
        if not self.objects:
            what = "selected" if props.selected_only else "visible"
            self.report({"ERROR"}, f"There is no {what} mesh to export.")
            return False
        self.size = real_size_cm(context, self.objects)
        return True

    def invoke(self, context, event):
        if ARTESAO_OT_create_client_link._thread is not None:
            self.report({"WARNING"}, "A link is already being made. Wait until it finishes.")
            return {"CANCELLED"}
        if not self._prepare(context):
            return {"CANCELLED"}
        kwargs = {"width": 380}
        try:
            return context.window_manager.invoke_props_dialog(self, title="Check the size", confirm_text="Create link", **kwargs)
        except TypeError:
            return context.window_manager.invoke_props_dialog(self, **kwargs)

    def draw(self, context):
        layout = self.layout
        layout.label(text=f"{len(self.objects)} part(s) of “{self.piece_name}”")
        layout.label(text=size_text(self.size), icon="FULLSCREEN_ENTER")
        if size_looks_wrong(self.size):
            layout.label(text="That size looks wrong for furniture.", icon="ERROR")
            layout.label(text="Check Scene > Units, and the N panel Dimensions.")
        else:
            layout.label(text="Does that match the real piece?")

    def execute(self, context):
        if not getattr(self, "objects", None) and not self._prepare(context):
            return {"CANCELLED"}
        props = context.scene.artesao_link
        self.report({"INFO"}, f"Exporting {self.piece_name}: {size_text(self.size)}")
        try:
            path = export_glb(context, self.objects, self.piece_name)
        except Exception as error:  # noqa: BLE001
            self.report({"ERROR"}, f"Export failed: {error}")
            return {"CANCELLED"}

        state = {"step": "Sending the piece…", "job": None, "error": None, "done": False}
        ARTESAO_OT_create_client_link._state = state

        def work():
            try:
                state["job"] = publish(path, self.piece_name, progress=lambda text: state.__setitem__("step", text))
            except Exception as error:  # noqa: BLE001
                state["error"] = str(error) or "The link could not be created."
            finally:
                state["done"] = True

        thread = threading.Thread(target=work, daemon=True)
        ARTESAO_OT_create_client_link._thread = thread
        thread.start()
        props.status = f"{size_text(self.size)} · {state['step']}"
        props.busy = True
        self._timer = context.window_manager.event_timer_add(0.5, window=context.window)
        context.window_manager.modal_handler_add(self)
        return {"RUNNING_MODAL"}

    def modal(self, context, event):
        if event.type != "TIMER":
            return {"PASS_THROUGH"}
        state = ARTESAO_OT_create_client_link._state
        props = context.scene.artesao_link
        if not state["done"]:
            text = f"Artesão: {state['step']}"
            if context.workspace:
                context.workspace.status_text_set(text)
            props.status = state["step"]
            redraw_sidebars()
            return {"PASS_THROUGH"}

        context.window_manager.event_timer_remove(self._timer)
        if context.workspace:
            context.workspace.status_text_set(None)
        ARTESAO_OT_create_client_link._thread = None
        props.busy = False
        if state["error"]:
            props.status = state["error"]
            self.report({"ERROR"}, state["error"])
        else:
            job = state["job"]
            url = job.get("url", "")
            props.last_link = url
            props.last_name = self.piece_name
            context.window_manager.clipboard = url
            props.status = "Link copied. Paste it into your message to the client."
            if job.get("warning"):
                props.status = f"{props.status} {job['warning']}"
            self.report({"INFO"}, f"Link copied: {url}")
        redraw_sidebars()
        return {"FINISHED"}


class ARTESAO_OT_copy_link(bpy.types.Operator):
    """Copy the last client link again"""

    bl_idname = "artesao.copy_link"
    bl_label = "Copy link"

    def execute(self, context):
        context.window_manager.clipboard = context.scene.artesao_link.last_link
        self.report({"INFO"}, "Link copied.")
        return {"FINISHED"}


class ARTESAO_OT_open_app(bpy.types.Operator):
    """Open the 3D Share app, where links can be taken down"""

    bl_idname = "artesao.open_app"
    bl_label = "Open 3D Share"

    def execute(self, context):
        try:
            if not server_running():
                start_server()
        except Exception as error:  # noqa: BLE001
            self.report({"ERROR"}, str(error))
            return {"CANCELLED"}
        bpy.ops.wm.url_open(url=SERVER + "/")
        return {"FINISHED"}


class ARTESAO_OT_export_twinmotion(bpy.types.Operator):
    """Save an FBX next to this .blend for Twinmotion, at real size with the grain scale baked in"""

    bl_idname = "artesao.export_twinmotion"
    bl_label = "Export for Twinmotion"

    filepath: bpy.props.StringProperty(subtype="FILE_PATH")
    filename_ext = ".fbx"
    filter_glob: bpy.props.StringProperty(default="*.fbx", options={"HIDDEN"})

    def invoke(self, context, event):
        props = context.scene.artesao_link
        if not pieces_to_export(context, props.selected_only):
            self.report({"ERROR"}, "There is no mesh to export.")
            return {"CANCELLED"}
        self.filepath = twinmotion_default_path()
        context.window_manager.fileselect_add(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        props = context.scene.artesao_link
        objects = pieces_to_export(context, props.selected_only)
        if not objects:
            self.report({"ERROR"}, "There is no mesh to export.")
            return {"CANCELLED"}
        filepath = bpy.path.ensure_ext(self.filepath or twinmotion_default_path(), ".fbx")
        size = real_size_cm(context, objects)
        if context.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        try:
            result = export_twinmotion(context, objects, filepath)
        except Exception as error:  # noqa: BLE001
            props.twinmotion_status = f"Export failed: {error}"
            self.report({"ERROR"}, props.twinmotion_status)
            return {"CANCELLED"}
        props.twinmotion_path = filepath
        grain = f" Grain scale baked into {result['baked']} part(s)." if result["baked"] else ""
        props.twinmotion_status = f"Saved {result['parts']} part(s), {size_text(size)}.{grain}"
        props.twinmotion_notes = "\n".join(result["notes"])
        self.report({"INFO"}, f"Saved {filepath}")
        return {"FINISHED"}


class ARTESAO_OT_open_twinmotion_folder(bpy.types.Operator):
    """Show the exported FBX in its folder"""

    bl_idname = "artesao.open_twinmotion_folder"
    bl_label = "Open folder"

    def execute(self, context):
        path = context.scene.artesao_link.twinmotion_path
        if not path or not os.path.exists(path):
            self.report({"ERROR"}, "The exported file is not there any more.")
            return {"CANCELLED"}
        if sys.platform == "win32":
            subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
        else:
            bpy.ops.wm.path_open(filepath=os.path.dirname(path))
        return {"FINISHED"}


class ArtesaoLinkProps(bpy.types.PropertyGroup):
    client_name: bpy.props.StringProperty(
        name="Name",
        description="What the client sees at the top of the page, for example: Walnut coffee table",
    )
    selected_only: bpy.props.BoolProperty(
        name="Selected objects only",
        description="Off: every visible mesh. On: only the meshes you have selected",
        default=False,
    )
    status: bpy.props.StringProperty()
    busy: bpy.props.BoolProperty(default=False)
    last_link: bpy.props.StringProperty()
    last_name: bpy.props.StringProperty()
    twinmotion_path: bpy.props.StringProperty(subtype="FILE_PATH")
    twinmotion_status: bpy.props.StringProperty()
    twinmotion_notes: bpy.props.StringProperty()


class ARTESAO_PT_client_link(bpy.types.Panel):
    bl_label = "Client link"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Artesão"

    def draw(self, context):
        layout = self.layout
        props = context.scene.artesao_link
        layout.prop(props, "client_name")
        layout.prop(props, "selected_only")
        objects = pieces_to_export(context, props.selected_only)
        if objects:
            box = layout.box()
            box.label(text=f"{len(objects)} part(s)")
            box.label(text=size_text(real_size_cm(context, objects)))
        row = layout.row()
        row.scale_y = 1.8
        row.enabled = not props.busy
        row.operator(ARTESAO_OT_create_client_link.bl_idname, icon="WORLD")
        if props.status:
            col = layout.column(align=True)
            for line in wrap(props.status, 38):
                col.label(text=line)
        if props.last_link:
            box = layout.box()
            box.label(text=props.last_name or "Last link", icon="LINKED")
            box.label(text=props.last_link.replace("https://", ""))
            row = box.row(align=True)
            row.operator(ARTESAO_OT_copy_link.bl_idname, icon="COPYDOWN")
            row.operator("wm.url_open", text="Open", icon="URL").url = props.last_link
        layout.operator(ARTESAO_OT_open_app.bl_idname, icon="PREFERENCES")


class ARTESAO_PT_twinmotion(bpy.types.Panel):
    bl_label = "Twinmotion"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Artesão"

    def draw(self, context):
        layout = self.layout
        props = context.scene.artesao_link
        row = layout.row()
        row.scale_y = 1.6
        row.operator(ARTESAO_OT_export_twinmotion.bl_idname, icon="EXPORT")
        layout.label(text="Uses the same parts as the client link above.")
        if props.twinmotion_path:
            box = layout.box()
            for line in wrap(props.twinmotion_status, 38):
                box.label(text=line)
            box.label(text=os.path.basename(props.twinmotion_path), icon="FILE")
            box.label(text=os.path.dirname(props.twinmotion_path))
            box.operator(ARTESAO_OT_open_twinmotion_folder.bl_idname, icon="FILE_FOLDER")
        note = layout.box()
        note.label(text="Set in Twinmotion:", icon="INFO")
        for line in wrap("Coat, sheen and normal strength do not travel in an FBX. Set them on the material in Twinmotion.", 38):
            note.label(text=line)
        if props.twinmotion_notes:
            for item in props.twinmotion_notes.split("\n"):
                for line in wrap(item, 38):
                    note.label(text=line)


def wrap(text, width):
    words, lines, line = text.split(), [], ""
    for word in words:
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    if line:
        lines.append(line)
    return lines


class ArtesaoPreferences(bpy.types.AddonPreferences):
    bl_idname = __name__

    app_folder: bpy.props.StringProperty(
        name="3D Share app folder",
        subtype="DIR_PATH",
        default=DEFAULT_APP_FOLDER,
    )

    def draw(self, context):
        self.layout.prop(self, "app_folder")


CLASSES = (
    ArtesaoLinkProps,
    ArtesaoPreferences,
    ARTESAO_OT_create_client_link,
    ARTESAO_OT_copy_link,
    ARTESAO_OT_open_app,
    ARTESAO_OT_export_twinmotion,
    ARTESAO_OT_open_twinmotion_folder,
    ARTESAO_PT_client_link,
    ARTESAO_PT_twinmotion,
)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.artesao_link = bpy.props.PointerProperty(type=ArtesaoLinkProps)


def unregister():
    del bpy.types.Scene.artesao_link
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    register()
