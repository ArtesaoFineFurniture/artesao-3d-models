#!/usr/bin/env python3
"""Turn a USDZ into a glTF in meters and Y-up.

Fusion's USDZ is kept as the iPhone file. This builds the matching web model
from UsdPreviewSurface colors and textures. A file with no readable mesh is
reported as a failure so the caller can ask for an FBX instead.
"""

import json
import os
import struct
import sys
import traceback
from pathlib import Path

from pxr import Gf, Sdf, Usd, UsdGeom, UsdShade


def fail(message):
    print(json.dumps({"ok": False, "error": message}))
    sys.exit(1)


def sanitize(name):
    cleaned = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(name or "Material"))
    cleaned = cleaned.strip("_") or "Material"
    return cleaned[:64]


def stage_up(stage):
    up = str(UsdGeom.GetStageUpAxis(stage) or "Y").upper()
    return "Z" if up == "Z" else "Y"


def to_y_up(x, y, z, up):
    if up == "Z":
        return (x, z, -y)
    return (x, y, z)


def vec3(value):
    return (float(value[0]), float(value[1]), float(value[2]))


def length3(value):
    return (value[0] ** 2 + value[1] ** 2 + value[2] ** 2) ** 0.5


def normalize3(value):
    scale = length3(value) or 1.0
    return (value[0] / scale, value[1] / scale, value[2] / scale)


def face_normal(a, b, c):
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    return normalize3((uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx))


def flattened(primvar):
    if primvar is None or not primvar.IsDefined():
        return None, None
    values = primvar.ComputeFlattened()
    if values is None or len(values) == 0:
        return None, None
    return values, str(primvar.GetInterpolation() or "vertex")


def at_index(values, interpolation, corner, point_index, face_index):
    if values is None:
        return None
    if interpolation == "faceVarying":
        return values[corner]
    if interpolation in ("vertex", "varying"):
        return values[point_index]
    if interpolation == "uniform":
        return values[face_index]
    if interpolation == "constant":
        return values[0]
    return None


def triangles_from_faces(counts):
    """Fan-triangulate each face. Furniture faces are convex quads or triangles."""
    triangles = []
    face_of_corner = []
    corner = 0
    for face_index, count in enumerate(counts):
        count = int(count)
        for _ in range(count):
            face_of_corner.append(face_index)
        if count >= 3:
            for offset in range(1, count - 1):
                triangles.append((corner, corner + offset, corner + offset + 1))
        corner += count
    return triangles, face_of_corner


def bound_material(prim):
    api = UsdShade.MaterialBindingAPI(prim)
    try:
        result = api.ComputeBoundMaterial()
    except Exception:
        return None
    material = result[0] if isinstance(result, tuple) else result
    if material is None:
        return None
    target = material.GetPrim() if hasattr(material, "GetPrim") else None
    if target is not None and not target.IsValid():
        return None
    return material


def shader_port(port):
    """UsdShade returns an empty input object when the name is missing. Using it throws."""
    if port is None:
        return None
    try:
        attr = port.GetAttr()
        if not attr or not attr.IsValid():
            return None
    except Exception:
        return None
    return port


def connected_shader(shader_port_value):
    port = shader_port(shader_port_value)
    if port is None:
        return None
    try:
        if not port.HasConnectedSource():
            return None
        source = port.GetConnectedSource()
    except Exception:
        return None
    connectable = source[0] if isinstance(source, tuple) else source
    if connectable is None:
        return None
    prim = connectable.GetPrim() if hasattr(connectable, "GetPrim") else connectable
    try:
        shader = UsdShade.Shader(prim)
        if not shader or not shader.GetPrim().IsValid():
            return None
    except Exception:
        return None
    return shader


def defined_input(shader, name):
    if shader is None:
        return None
    try:
        return shader_port(shader.GetInput(name))
    except Exception:
        return None


def preview_shader(material):
    shader = None
    try:
        shader = connected_shader(material.GetSurfaceOutput())
    except Exception:
        shader = None
    if shader is not None and shader.GetIdAttr().Get() == "UsdPreviewSurface":
        return shader
    try:
        children = material.GetPrim().GetChildren()
    except Exception:
        return shader
    for child in children:
        candidate = UsdShade.Shader(child)
        if candidate and candidate.GetIdAttr().Get() == "UsdPreviewSurface":
            return candidate
    return shader


def asset_file(asset, usdz_path):
    if asset is None:
        return None
    if isinstance(asset, Sdf.AssetPath):
        candidates = [asset.resolvedPath, asset.path]
    else:
        candidates = [str(asset)]
    for candidate in candidates:
        if candidate and os.path.isfile(candidate):
            return candidate
    name = Path(str(candidates[-1] or "")).name
    if name and usdz_path and os.path.isfile(usdz_path):
        import zipfile

        if zipfile.is_zipfile(usdz_path):
            with zipfile.ZipFile(usdz_path) as package:
                matches = [
                    entry
                    for entry in package.namelist()
                    if entry.endswith(name) and not entry.endswith("/")
                ]
                if matches:
                    dest = Path(usdz_path).with_suffix("")
                    # Caller copies bytes. Return a zip member marker.
                    return f"zip:{matches[0]}"
    return None


def copy_texture(shader, out_dir, images, usdz_path):
    if shader is None or shader.GetIdAttr().Get() != "UsdUVTexture":
        return None
    file_input = shader.GetInput("file")
    if file_input is None:
        return None
    located = asset_file(file_input.Get(), usdz_path)
    if not located:
        return None
    if located in images:
        return images[located]
    suffix = Path(located[4:] if located.startswith("zip:") else located).suffix.lower()
    if suffix not in (".png", ".jpg", ".jpeg"):
        suffix = ".png"
    file_name = f"tex_{len(images)}{suffix}"
    dest = out_dir / file_name
    if located.startswith("zip:"):
        import zipfile

        with zipfile.ZipFile(usdz_path) as package:
            dest.write_bytes(package.read(located[4:]))
    else:
        dest.write_bytes(Path(located).read_bytes())
    images[located] = file_name
    return file_name


def read_color(shader, name, images, out_dir, usdz_path):
    shader_input = defined_input(shader, name)
    if shader_input is None:
        return None, None
    texture = copy_texture(connected_shader(shader_input), out_dir, images, usdz_path)
    if texture:
        return None, texture
    try:
        value = shader_input.Get()
    except Exception:
        return None, None
    if value is None:
        return None, None
    try:
        return [float(value[0]), float(value[1]), float(value[2]), 1.0], None
    except Exception:
        return None, None


def read_float(shader, name):
    shader_input = defined_input(shader, name)
    if shader_input is None:
        return None
    try:
        if shader_input.HasConnectedSource():
            return None
        value = shader_input.Get()
    except Exception:
        return None
    if value is None:
        return None
    try:
        return float(value)
    except Exception:
        return None


def material_spec(prim, out_dir, images, usdz_path):
    spec = {
        "name": "Finish",
        "baseColorFactor": [0.40, 0.26, 0.16, 1.0],
        "metallicFactor": 0.0,
        "roughnessFactor": 0.55,
        "baseColorTexture": None,
        "normalTexture": None,
        "doubleSided": True,
    }
    display, _interpolation = flattened(UsdGeom.PrimvarsAPI(prim).GetPrimvar("displayColor"))
    if display is not None:
        color = vec3(display[0])
        spec["baseColorFactor"] = [color[0], color[1], color[2], 1.0]
    material = bound_material(prim)
    if material is None:
        return spec
    spec["name"] = sanitize(material.GetPrim().GetName())
    shader = preview_shader(material)
    color, texture = read_color(shader, "diffuseColor", images, out_dir, usdz_path)
    if color is not None:
        spec["baseColorFactor"] = color
    if texture is not None:
        spec["baseColorTexture"] = texture
        # A connected texture replaces the color. Leave the factor white so the
        # photograph is not tinted by the fallback wood color.
        if color is None:
            spec["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
    _normal_color, normal = read_color(shader, "normal", images, out_dir, usdz_path)
    if normal is not None:
        spec["normalTexture"] = normal
    metallic = read_float(shader, "metallic")
    roughness = read_float(shader, "roughness")
    if metallic is not None:
        spec["metallicFactor"] = metallic
    if roughness is not None:
        spec["roughnessFactor"] = roughness
    opacity = read_float(shader, "opacity")
    if opacity is not None:
        spec["baseColorFactor"][3] = max(0.0, min(1.0, opacity))
    return spec


def extract_mesh(prim, cache, meters, up, out_dir, images, usdz_path):
    mesh = UsdGeom.Mesh(prim)
    points = mesh.GetPointsAttr().Get()
    counts = mesh.GetFaceVertexCountsAttr().Get()
    indices = mesh.GetFaceVertexIndicesAttr().Get()
    if not points or not counts or not indices:
        return None
    triangles, face_of_corner = triangles_from_faces(counts)
    if not triangles:
        return None

    normals = mesh.GetNormalsAttr().Get()
    normal_interpolation = str(mesh.GetNormalsInterpolation() or "vertex")
    if normals is None or len(normals) == 0:
        primvar_normals, normal_interpolation = flattened(UsdGeom.PrimvarsAPI(prim).GetPrimvar("normals"))
        normals = primvar_normals
    uvs, uv_interpolation = flattened(UsdGeom.PrimvarsAPI(prim).GetPrimvar("st"))
    if uvs is None:
        uvs, uv_interpolation = flattened(UsdGeom.PrimvarsAPI(prim).GetPrimvar("uv"))

    xform = cache.GetLocalToWorldTransform(prim)
    spec = material_spec(prim, out_dir, images, usdz_path)
    sided = mesh.GetDoubleSidedAttr()
    if sided and sided.IsAuthored() and sided.Get() is not None:
        spec["doubleSided"] = bool(sided.Get())

    positions = []
    out_normals = []
    out_uvs = []
    out_indices = []

    def place(point_index, corner):
        point = points[int(indices[corner])]
        world = xform.Transform(Gf.Vec3d(float(point[0]), float(point[1]), float(point[2])))
        positioned = to_y_up(world[0] * meters, world[1] * meters, world[2] * meters, up)
        normal_value = at_index(normals, normal_interpolation, corner, int(indices[corner]), face_of_corner[corner])
        uv_value = at_index(uvs, uv_interpolation, corner, int(indices[corner]), face_of_corner[corner])
        if uv_value is None:
            uv = (0.0, 0.0)
        else:
            uv = (float(uv_value[0]), 1.0 - float(uv_value[1]))
        positions.append(positioned)
        out_uvs.append(uv)
        if normal_value is None:
            out_normals.append(None)
        else:
            direction = xform.TransformDir(Gf.Vec3d(float(normal_value[0]), float(normal_value[1]), float(normal_value[2])))
            out_normals.append(normalize3(to_y_up(direction[0], direction[1], direction[2], up)))
        return len(positions) - 1

    for a, b, c in triangles:
        out_indices.extend([place(int(indices[a]), a), place(int(indices[b]), b), place(int(indices[c]), c)])

    for index in range(0, len(out_indices), 3):
        if out_normals[out_indices[index]] is not None:
            continue
        computed = face_normal(
            positions[out_indices[index]],
            positions[out_indices[index + 1]],
            positions[out_indices[index + 2]],
        )
        for slot in range(3):
            if out_normals[out_indices[index + slot]] is None:
                out_normals[out_indices[index + slot]] = computed
    if any(normal is None for normal in out_normals):
        out_normals = [normal or (0.0, 1.0, 0.0) for normal in out_normals]

    return {
        "positions": positions,
        "normals": out_normals,
        "uvs": out_uvs,
        "indices": out_indices,
        "material": spec,
    }


def pack_floats(values):
    flat = []
    for value in values:
        flat.extend(value)
    return struct.pack("<" + "f" * len(flat), *flat)


def write_gltf(out_dir, meshes):
    buffer = bytearray()
    buffer_views = []
    accessors = []
    textures = []
    images = []
    materials = []
    material_index = {}
    texture_index = {}

    def align(size):
        while len(buffer) % size:
            buffer.append(0)

    def add_view(blob, target=None):
        align(4)
        offset = len(buffer)
        buffer.extend(blob)
        view = {"buffer": 0, "byteOffset": offset, "byteLength": len(blob)}
        if target is not None:
            view["target"] = target
        buffer_views.append(view)
        return len(buffer_views) - 1

    def add_accessor(view, component, count, accessor_type, values=None):
        accessor = {
            "bufferView": view,
            "componentType": component,
            "count": count,
            "type": accessor_type,
        }
        if values is not None and accessor_type == "VEC3":
            accessor["min"] = [min(value[axis] for value in values) for axis in range(3)]
            accessor["max"] = [max(value[axis] for value in values) for axis in range(3)]
        accessors.append(accessor)
        return len(accessors) - 1

    def texture_for(file_name):
        if not file_name:
            return None
        if file_name in texture_index:
            return texture_index[file_name]
        images.append({"uri": file_name})
        textures.append({"sampler": 0, "source": len(images) - 1})
        texture_index[file_name] = len(textures) - 1
        return texture_index[file_name]

    def material_for(spec):
        key = json.dumps(spec, sort_keys=True)
        if key in material_index:
            return material_index[key]
        material = {
            "name": spec["name"],
            "doubleSided": bool(spec["doubleSided"]),
            "pbrMetallicRoughness": {
                "baseColorFactor": spec["baseColorFactor"],
                "metallicFactor": spec["metallicFactor"],
                "roughnessFactor": spec["roughnessFactor"],
            },
        }
        base = texture_for(spec["baseColorTexture"])
        if base is not None:
            material["pbrMetallicRoughness"]["baseColorTexture"] = {"index": base}
        normal = texture_for(spec["normalTexture"])
        if normal is not None:
            material["normalTexture"] = {"index": normal}
        materials.append(material)
        material_index[key] = len(materials) - 1
        return material_index[key]

    primitives = []
    for mesh in meshes:
        index_list = mesh["indices"]
        use_short = max(index_list) < 65535
        index_blob = struct.pack("<" + ("H" if use_short else "I") * len(index_list), *index_list)
        primitives.append({
            "attributes": {
                "POSITION": add_accessor(add_view(pack_floats(mesh["positions"]), 34962), 5126, len(mesh["positions"]), "VEC3", mesh["positions"]),
                "NORMAL": add_accessor(add_view(pack_floats(mesh["normals"]), 34962), 5126, len(mesh["normals"]), "VEC3"),
                "TEXCOORD_0": add_accessor(add_view(pack_floats(mesh["uvs"]), 34962), 5126, len(mesh["uvs"]), "VEC2"),
            },
            "indices": add_accessor(add_view(index_blob, 34963), 5123 if use_short else 5125, len(index_list), "SCALAR"),
            "material": material_for(mesh["material"]),
            "mode": 4,
        })

    gltf = {
        "asset": {"version": "2.0", "generator": "Artesao usdz_to_gltf"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "Piece"}],
        "meshes": [{"name": "Piece", "primitives": primitives}],
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"uri": "model.bin", "byteLength": len(buffer)}],
    }
    if images:
        gltf["images"] = images
        gltf["textures"] = textures
        gltf["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
    (out_dir / "model.gltf").write_text(json.dumps(gltf), encoding="utf-8")
    (out_dir / "model.bin").write_bytes(buffer)


def visible_mesh(prim):
    if not prim.IsA(UsdGeom.Mesh):
        return False
    imageable = UsdGeom.Imageable(prim)
    if str(imageable.ComputeVisibility()) == "invisible":
        return False
    purpose = str(imageable.ComputePurpose())
    return purpose not in ("guide", "proxy")


def convert(usdz_path, out_dir):
    stage = Usd.Stage.Open(usdz_path)
    if not stage:
        fail("Could not open this USDZ.")
    meters = float(UsdGeom.GetStageMetersPerUnit(stage) or 1.0)
    if not meters > 0:
        meters = 1.0
    up = stage_up(stage)
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    cache = UsdGeom.XformCache()
    images = {}
    meshes = []
    for prim in stage.Traverse(Usd.TraverseInstanceProxies()):
        if not visible_mesh(prim):
            continue
        extracted = extract_mesh(prim, cache, meters, up, out_path, images, usdz_path)
        if extracted and extracted["positions"]:
            meshes.append(extracted)
    if not meshes:
        fail("This USDZ has no furniture mesh that could be read.")
    write_gltf(out_path, meshes)
    return {
        "ok": True,
        "gltf": str(out_path / "model.gltf"),
        "meshes": len(meshes),
        "materials": len({json.dumps(mesh["material"], sort_keys=True) for mesh in meshes}),
        "textures": len(images),
        "upAxis": up,
        "metersPerUnit": meters,
    }


def main():
    if len(sys.argv) != 3:
        fail("Usage: usdz_to_gltf.py <input.usdz> <output-directory>")
    print(json.dumps(convert(sys.argv[1], sys.argv[2])))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        sys.stderr.write(traceback.format_exc())
        print(json.dumps({"ok": False, "error": str(exc)}))
        sys.exit(1)
