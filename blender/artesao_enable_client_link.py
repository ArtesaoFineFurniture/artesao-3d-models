# Keeps the Artesao "Create client link" add-on switched on, even if Blender
# saves its preferences from a session that started before it was installed.
# It waits until Blender has finished starting, then checks once.
import bpy

MODULE = "artesao_client_link"


def _ensure_enabled():
    import addon_utils
    try:
        if not addon_utils.check(MODULE)[1]:
            addon_utils.enable(MODULE, default_set=True, persistent=True)
    except Exception as error:  # noqa: BLE001
        print("Artesao client link could not be switched on:", error)
    return None


def register():
    if not bpy.app.background:
        bpy.app.timers.register(_ensure_enabled, first_interval=2.0, persistent=True)


def unregister():
    pass