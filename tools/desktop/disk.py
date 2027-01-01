# dmgbuild configuration. Locations are icon centers in Finder points.
import os

base = os.environ["LASERLAB_IMAGE_ROOT"]
app = os.path.join(base, "LaserLab.app")
format = "UDZO"
filesystem = "HFS+"
files = [app, os.path.join(base, "Setup Help.html")]
symlinks = {"Applications": "/Applications"}
background = os.path.join(base, "background.png")
icon = os.path.join(app, "Contents", "Resources", "LaserLab.icns")
window_rect = ((180, 140), (620, 444))
default_view = "icon-view"
show_pathbar = False
show_sidebar = False
show_toolbar = False
show_status_bar = False
show_tab_view = False
arrange_by = None
text_size = 13
icon_size = 82
icon_locations = {
    "LaserLab.app": (151, 158),
    "Applications": (469, 158),
    "Setup Help.html": (310, 340),
}
