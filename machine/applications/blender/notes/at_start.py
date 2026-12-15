# Runs in Blender at its start. Two ways in for the agent of this workcell:
# - the add-on "MCP for Blender" listens on a port of this computer that comes from the number of the Unix user, so
#   that two workcells on one machine do not get the Blender of each other by accident. The program "tools" beside
#   this file is the tool server that talks to it.
# - a folder that only this Unix user can write: files of code that are put there run in the open scene ("app run").
import bpy, addon_utils, contextlib, glob, io, os, sys, traceback

INBOX = os.path.join(os.environ["APPLICATION_STATE"], "code")
os.makedirs(INBOX, exist_ok=True)
bpy.context.preferences.view.show_splash = False


def run_waiting_code():
    for path in sorted(glob.glob(os.path.join(INBOX, "*.py"))):
        said = io.StringIO()
        try:
            window = bpy.context.window_manager.windows[0]
            area = next(a for a in window.screen.areas if a.type == "VIEW_3D")
            region = next(r for r in area.regions if r.type == "WINDOW")
            with contextlib.redirect_stdout(said), bpy.context.temp_override(window=window, area=area, region=region):
                exec(compile(open(path).read(), path, "exec"), {"__name__": "__main__", "bpy": bpy})
            said.write("\nDone. Look at the result with: app look\n")
        except Exception:
            said.write(traceback.format_exc())
        os.remove(path)
        with open(path[:-3] + ".tmp", "w") as out:
            out.write(said.getvalue())
        os.rename(path[:-3] + ".tmp", path[:-3] + ".out")
    return 0.2


bpy.app.timers.register(run_waiting_code, persistent=True)


def start_the_add_on():
    scene = bpy.context.scene
    if scene is None:
        return 0.5
    sys.path.insert(0, "/opt/blender-addons")
    addon_utils.enable("blender_mcp", default_set=True)
    scene.blendermcp_port = 20000 + os.getuid() % 20000
    bpy.ops.blendermcp.start_server()
    return None


bpy.app.timers.register(start_the_add_on, first_interval=0.5)
