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
    "version": (1, 0, 0),
    "blender": (4, 2, 0),
    "location": "3D Viewport > Sidebar (N) > Artesão",
    "description": "Export the piece at real size and make a private 3D / AR link for a client",
    "category": "Import-Export",
}

import json
import os
import struct
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

import bpy
from mathutils import Vector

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
                props.status = job["warning"]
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
    ARTESAO_PT_client_link,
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
