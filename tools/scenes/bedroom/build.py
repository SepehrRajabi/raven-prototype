"""Build and render Raven's built-in "bedroom" scene.

Run with Blender 4.2 or newer (tested with 5.3):

    blender -b -P tools/scenes/bedroom/build.py -- --out apps/desktop/src/assets/scenes/bedroom

It downloads CC0 models, textures and a night sky from Poly Haven into a cache folder
outside the repository (--cache, default: the user's cache directory), builds a small
bedroom around four places to sit, and writes three files to --out:

- backdrop.webp: the room, 2560x1440.
- foreground.webp: only what stands in front of the people, with alpha.
- manifest.json: the places, measured by projecting a marker at each seat into the camera,
  so the figures land exactly where the picture has room for them.

Options: --preview renders at a quarter of the size with few samples, for checking the
composition quickly. --samples sets the Cycles sample count. --save-blend keeps the built
scene next to the output, for adjusting it by hand.
"""

import argparse
import json
import math
import os
import sys
import urllib.request
from pathlib import Path

import bmesh
import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

API = "https://api.polyhaven.com"
USER_AGENT = "raven-scene-builder/1 (https://github.com/soroushtaheri/raven)"

WIDTH, HEIGHT = 2560, 1440
# Figures are drawn for someone this tall standing; a seated figure keeps the same scale.
PERSON_HEIGHT = 1.7

# Room, in metres. The camera looks in through the missing front wall (y < FRONT).
ROOM_LEFT, ROOM_RIGHT = -2.3, 2.3
FRONT, BACK = -1.2, 3.0
CEILING = 2.6
WINDOW = {"x0": -1.35, "x1": -0.05, "z0": 0.85, "z1": 2.15}

MODELS = {
    "bed": "GothicBed_01",
    "pillows": "throw_pillows_01",
    "armchair": "ArmChair_01",
    "desk": "ClassicConsole_01",
    "desk_chair": "painted_wooden_chair_01",
    "lamp": "vintage_oil_lamp",
    "bench": "painted_wooden_bench",
    "plant": "potted_plant_01",
}
TEXTURES = {"floor": "wood_floor", "wall": "painted_plaster_wall", "rug": "fabric_pattern_07"}
SKY = "moonlit_golf"


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--cache", type=Path, default=default_cache())
    parser.add_argument("--samples", type=int, default=256)
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--save-blend", action="store_true")
    return parser.parse_args(argv)


def default_cache():
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache"
    return Path(base) / "raven-scenes" / "polyhaven"


# --- Poly Haven -------------------------------------------------------------------------


def fetch_json(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def download(url, target: Path):
    if target.exists() and target.stat().st_size > 0:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=300) as response, open(target.with_suffix(target.suffix + ".part"), "wb") as out:
        out.write(response.read())
    target.with_suffix(target.suffix + ".part").replace(target)
    return target


def fetch_model(asset, cache: Path):
    """The 1k glTF of a model, with its buffers and textures beside it."""
    files = fetch_json(f"{API}/files/{asset}")
    gltf = files["gltf"]["1k"]["gltf"]
    folder = cache / "models" / asset
    for relative, include in gltf.get("include", {}).items():
        download(include["url"], folder / relative)
    return download(gltf["url"], folder / Path(gltf["url"]).name)


def fetch_texture(asset, cache: Path):
    files = fetch_json(f"{API}/files/{asset}")
    folder = cache / "textures" / asset
    maps = {}
    # A fabric with several colourways has col_1, col_2… instead of Diffuse.
    for key, name in (("Diffuse", "diff"), ("col_1", "diff"), ("nor_gl", "nor"), ("Rough", "rough")):
        if key in files and name not in maps:
            url = files[key]["1k"]["jpg"]["url"]
            maps[name] = download(url, folder / Path(url).name)
    return maps


def fetch_sky(asset, cache: Path):
    url = fetch_json(f"{API}/files/{asset}")["hdri"]["2k"]["hdr"]["url"]
    return download(url, cache / "hdris" / Path(url).name)


# --- Building -------------------------------------------------------------------------


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    for name in ("Room", "Foreground"):
        scene.collection.children.link(bpy.data.collections.new(name))
    return scene


def collection(name):
    return bpy.data.collections[name]


def box(name, x0, x1, y0, y1, z0, z1, material, into="Room"):
    """An axis-aligned box whose object coordinates are metres, so textures keep their scale."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for vertex in bm.verts:
        vertex.co.x = x0 if vertex.co.x < 0 else x1
        vertex.co.y = y0 if vertex.co.y < 0 else y1
        vertex.co.z = z0 if vertex.co.z < 0 else z1
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(material)
    collection(into).objects.link(obj)
    return obj


def textured_material(name, maps, metres_per_tile, tint=None, roughness=None):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = nodes["Principled BSDF"]
    coords = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (1 / metres_per_tile,) * 3
    links.new(coords.outputs["Object"], mapping.inputs["Vector"])

    def image(path, non_color=False):
        node = nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(str(path), check_existing=True)
        node.projection = "BOX"
        node.projection_blend = 0.2
        if non_color:
            node.image.colorspace_settings.name = "Non-Color"
        links.new(mapping.outputs["Vector"], node.inputs["Vector"])
        return node

    color = image(maps["diff"]).outputs["Color"]
    if tint:
        mix = nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        links.new(color, mix.inputs["A"])
        mix.inputs["B"].default_value = (*tint, 1.0)
        color = mix.outputs["Result"]
    links.new(color, shader.inputs["Base Color"])
    if roughness is not None:
        shader.inputs["Roughness"].default_value = roughness
    elif "rough" in maps:
        links.new(image(maps["rough"], True).outputs["Color"], shader.inputs["Roughness"])
    if "nor" in maps:
        normal = nodes.new("ShaderNodeNormalMap")
        normal.inputs["Strength"].default_value = 0.6
        links.new(image(maps["nor"], True).outputs["Color"], normal.inputs["Color"])
        links.new(normal.outputs["Normal"], shader.inputs["Normal"])
    return material


def plain_material(name, color, roughness=0.6, emission=None, strength=0.0):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Roughness"].default_value = roughness
    if emission:
        shader.inputs["Emission Color"].default_value = (*emission, 1.0)
        shader.inputs["Emission Strength"].default_value = strength
    return material


def import_model(asset, cache, x, y, rotation_deg, into="Room", z=0.0, scale=1.0):
    """Import a model and stand it on z with the centre of its footprint at (x, y)."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(fetch_model(asset, cache)))
    added = [obj for obj in bpy.data.objects if obj not in before]
    root = bpy.data.objects.new(asset, None)
    collection(into).objects.link(root)
    for obj in added:
        for owner in list(obj.users_collection):
            owner.objects.unlink(obj)
        collection(into).objects.link(obj)
        if obj.parent is None:
            obj.parent = root
    root.scale = (scale,) * 3
    root.rotation_euler.z = math.radians(rotation_deg)
    bpy.context.view_layer.update()
    corners = [obj.matrix_world @ Vector(corner) for obj in added if obj.type == "MESH" for corner in obj.bound_box]
    low = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    high = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    root.location = Vector((x - (low.x + high.x) / 2, y - (low.y + high.y) / 2, z - low.z))
    bpy.context.view_layer.update()
    return root, high - low


def build_room(cache):
    floor_maps = fetch_texture(TEXTURES["floor"], cache)
    wall_maps = fetch_texture(TEXTURES["wall"], cache)
    rug_maps = fetch_texture(TEXTURES["rug"], cache)
    floor = textured_material("Floor", floor_maps, 2.0)
    wall = textured_material("Wall", wall_maps, 2.5, tint=(0.93, 0.86, 0.76), roughness=0.85)
    ceiling = plain_material("Ceiling", (0.82, 0.78, 0.72), 0.9)
    trim = plain_material("Trim", (0.32, 0.22, 0.15), 0.5)
    rug = textured_material("Rug", rug_maps, 0.9, roughness=0.95)

    t = 0.12
    box("Floor", ROOM_LEFT - t, ROOM_RIGHT + t, FRONT, BACK + t, -t, 0, floor)
    box("Ceiling", ROOM_LEFT - t, ROOM_RIGHT + t, FRONT, BACK + t, CEILING, CEILING + t, ceiling)
    box("Wall left", ROOM_LEFT - t, ROOM_LEFT, FRONT, BACK + t, 0, CEILING, wall)
    box("Wall right", ROOM_RIGHT, ROOM_RIGHT + t, FRONT, BACK + t, 0, CEILING, wall)
    w = WINDOW
    box("Wall back left", ROOM_LEFT, w["x0"], BACK, BACK + t, 0, CEILING, wall)
    box("Wall back right", w["x1"], ROOM_RIGHT, BACK, BACK + t, 0, CEILING, wall)
    box("Wall under window", w["x0"], w["x1"], BACK, BACK + t, 0, w["z0"], wall)
    box("Wall over window", w["x0"], w["x1"], BACK, BACK + t, w["z1"], CEILING, wall)
    box("Sill", w["x0"] - 0.05, w["x1"] + 0.05, BACK - 0.08, BACK + t, w["z0"] - 0.03, w["z0"], trim)
    mid = (w["x0"] + w["x1"]) / 2
    box("Mullion", mid - 0.02, mid + 0.02, BACK + 0.04, BACK + 0.07, w["z0"], w["z1"], trim)
    box("Transom", w["x0"], w["x1"], BACK + 0.04, BACK + 0.07, 1.62, 1.66, trim)
    box("Skirting left", ROOM_LEFT, ROOM_LEFT + 0.015, FRONT, BACK, 0, 0.1, trim)
    box("Skirting right", ROOM_RIGHT - 0.015, ROOM_RIGHT, FRONT, BACK, 0, 0.1, trim)
    box("Rug", -1.1, 0.9, 0.4, 2.2, 0, 0.012, rug)


def furnish(cache):
    import_model(MODELS["bed"], cache, 1.45, 1.85, 0)
    import_model(MODELS["pillows"], cache, 1.45, 2.55, 0, z=0.55)
    import_model(MODELS["bench"], cache, (WINDOW["x0"] + WINDOW["x1"]) / 2, BACK - 0.3, 0)
    import_model(MODELS["desk"], cache, ROOM_LEFT + 0.3, 0.95, 90)
    import_model(MODELS["desk_chair"], cache, ROOM_LEFT + 0.95, 0.95, 90)
    import_model(MODELS["armchair"], cache, 0.0, -0.35, 75)
    import_model(MODELS["lamp"], cache, ROOM_LEFT + 0.3, 1.35, 0, z=desk_top())
    import_model(MODELS["plant"], cache, 1.65, -0.9, 30, into="Foreground")


def desk_top():
    bpy.context.view_layer.update()
    hit = ray_down(ROOM_LEFT + 0.3, 0.95, 1.5)
    return hit.z if hit else 0.8


def ray_down(x, y, z_from):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    hit, location, *_ = bpy.context.scene.ray_cast(depsgraph, Vector((x, y, z_from)), Vector((0, 0, -1)))
    return location if hit else None


def light(scene, sky_path):
    world = bpy.data.worlds.new("Night")
    scene.world = world
    world.use_nodes = True
    nodes, links = world.node_tree.nodes, world.node_tree.links
    environment = nodes.new("ShaderNodeTexEnvironment")
    environment.image = bpy.data.images.load(str(sky_path))
    background = nodes["Background"]
    background.inputs["Strength"].default_value = 0.6
    links.new(environment.outputs["Color"], background.inputs["Color"])

    def lamp(name, kind, location, energy, color, size=0.1, rotation=(0, 0, 0)):
        data = bpy.data.lights.new(name, kind)
        data.energy = energy
        data.color = color
        if kind == "AREA":
            data.size = size
        else:
            data.shadow_soft_size = size
        obj = bpy.data.objects.new(name, data)
        obj.location = location
        obj.rotation_euler = rotation
        collection("Room").objects.link(obj)
        return obj

    # The desk lamp's bulb, the warm heart of the room.
    lamp("Desk lamp", "POINT", (ROOM_LEFT + 0.3, 1.35, desk_top() + 0.2), 30, (1.0, 0.62, 0.32), 0.05)
    # A bedside glow and a low fill so the corners are not black.
    lamp("Bedside", "POINT", (2.0, 2.75, 0.9), 25, (1.0, 0.55, 0.28), 0.12)
    lamp("Fill", "AREA", (0.0, -0.8, 2.3), 60, (1.0, 0.78, 0.6), 2.5, (math.radians(-35), 0, 0))
    # Moonlight through the window.
    lamp("Moon", "AREA", ((WINDOW["x0"] + WINDOW["x1"]) / 2, BACK + 0.6, 1.5), 40, (0.55, 0.65, 1.0), 1.2, (math.radians(-90), 0, 0))


def camera(scene):
    data = bpy.data.cameras.new("Camera")
    data.lens = 21
    obj = bpy.data.objects.new("Camera", data)
    obj.location = (0.15, -3.4, 1.55)
    direction = Vector((0.0, 1.4, 0.75)) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(obj)
    scene.camera = obj
    return obj


# --- Places -------------------------------------------------------------------------

# Each place: where to look for the seat, from how high, and how the figure sits there.
PLACES = [
    {"id": "bed", "label": "the bed", "x": 0.95, "y": 1.6, "from": 0.9, "pose": "sit", "facing": "left"},
    {"id": "armchair", "label": "the armchair", "x": 0.0, "y": -0.3, "from": 0.6, "pose": "sit", "facing": "right"},
    {"id": "desk-chair", "label": "the desk chair", "x": ROOM_LEFT + 0.95, "y": 0.95, "from": 0.7, "pose": "sit", "facing": "left"},
    {"id": "window-seat", "label": "the window seat", "x": (WINDOW["x0"] + WINDOW["x1"]) / 2, "y": BACK - 0.3, "from": 0.7, "pose": "sit", "facing": "front"},
]
ARRIVAL = (0.6, -0.6)


def project(scene, cam, point: Vector):
    ndc = world_to_camera_view(scene, cam, point)
    return ndc.x * WIDTH, (1 - ndc.y) * HEIGHT


def measure_places(scene, cam):
    bpy.context.view_layer.update()
    places = []
    for place in PLACES:
        hit = ray_down(place["x"], place["y"], place["from"])
        if hit is None:
            raise SystemExit(f"Nothing to sit on at {place['id']}")
        seat = Vector((place["x"], place["y"], hit.z))
        x, y = project(scene, cam, seat)
        _, top = project(scene, cam, Vector((place["x"], place["y"], PERSON_HEIGHT)))
        _, floor = project(scene, cam, Vector((place["x"], place["y"], 0)))
        places.append({
            "id": place["id"], "label": place["label"],
            "x": round(x, 1), "y": round(y, 1), "scale": round((floor - top) / HEIGHT, 4),
            "pose": place["pose"], "facing": place["facing"],
        })
    feet = Vector((*ARRIVAL, 0))
    x, y = project(scene, cam, feet)
    _, top = project(scene, cam, feet + Vector((0, 0, PERSON_HEIGHT)))
    return places, {"x": round(x, 1), "y": round(y, 1), "scale": round((y - top) / HEIGHT, 4)}


# --- Rendering -------------------------------------------------------------------------


def configure_render(scene, args):
    scene.render.engine = "CYCLES"
    scale = 25 if args.preview else 100
    scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
    scene.render.resolution_percentage = scale
    scene.cycles.samples = 32 if args.preview else args.samples
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                prefs.compute_device_type = backend
            except TypeError:
                continue
            prefs.get_devices()
            gpus = [device for device in prefs.devices if device.type != "CPU"]
            if gpus:
                for device in prefs.devices:
                    device.use = device.type != "CPU"
                scene.cycles.device = "GPU"
                print(f"Rendering on {backend}: {', '.join(device.name for device in gpus)}")
                break
    except Exception as error:  # A missing GPU only makes the render slower.
        print(f"No GPU: {error}")
    settings = scene.render.image_settings
    if hasattr(settings, "media_type"):
        settings.media_type = "IMAGE"
    settings.file_format = "WEBP"
    settings.quality = 82


def render(scene, path: Path, transparent: bool):
    scene.render.film_transparent = transparent
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    layer = bpy.context.view_layer.layer_collection.children["Room"]
    # The foreground pass keeps the room for light and shadow, but cuts it out of the picture.
    layer.holdout = transparent
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def main():
    args = parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    args.cache.mkdir(parents=True, exist_ok=True)
    scene = reset_scene()
    build_room(args.cache)
    furnish(args.cache)
    light(scene, fetch_sky(SKY, args.cache))
    cam = camera(scene)
    configure_render(scene, args)
    places, arrival = measure_places(scene, cam)
    if args.save_blend:
        bpy.ops.wm.save_as_mainfile(filepath=str((args.out / "bedroom.blend").resolve()))
    render(scene, (args.out / "backdrop.webp").resolve(), transparent=False)
    render(scene, (args.out / "foreground.webp").resolve(), transparent=True)
    credits = "Models, textures and night sky from Poly Haven (CC0): " + ", ".join(
        sorted({*MODELS.values(), *TEXTURES.values(), SKY})
    ) + "."
    manifest = {
        "id": "bedroom",
        "name": "Bedroom",
        "madeWith": "people",
        "credits": credits,
        "width": WIDTH,
        "height": HEIGHT,
        "backdrop": "backdrop.webp",
        "foreground": "foreground.webp",
        "places": places,
        "arrival": arrival,
    }
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {args.out}")


main()
