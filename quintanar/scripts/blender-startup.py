# Run by start-blender.ps1 (blender --python): enables the blender-mcp add-on (installed as blender_mcp.py in the
# user add-ons folder) and starts its socket server on the scene's port (default 9876). Needs a GUI session:
# the add-on refuses to serve in background mode (-b) because its commands run on bpy.app.timers.
import bpy

MODULE = "blender_mcp"


def _enable():
    try:
        bpy.ops.preferences.addon_enable(module=MODULE)
        bpy.ops.wm.save_userpref()
        print("QuintanarMotion: enabled", MODULE)
    except Exception as exc:
        print("QuintanarMotion: could not enable", MODULE, exc)
        return None
    # The add-on schedules its own auto-start; this covers the case where it was already enabled.
    try:
        bpy.ops.blendermcp.start_server()
    except Exception as exc:
        print("QuintanarMotion: start_server:", exc)
    return None


# Wait for the window and scene context.
bpy.app.timers.register(_enable, first_interval=1.0)
