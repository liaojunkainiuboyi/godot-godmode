@tool
extends EditorScenePostImport
# Godot Pipeline. This import-time adapter has no project plugin dependency.
# glTF: tangent direction in RG, strength in B. Godot: direction in RG,
# strength in A. Keep the source GLB and every unrelated material unchanged.
const CHANNEL := "KHR_materials_anisotropy"
const MAX_PIXELS := 4194304
var _why := ""
var _used := 0

func _fail(message: String) -> Node:
	push_error("Godot Pipeline anisotropy: "+message)
	return null

func _image(doc: Dictionary, ext: Dictionary, stream: FileAccess, offset: int, size: int) -> Image:
	var pixels := Image.new()
	var info: Dictionary = ext.get("anisotropyTexture",{})
	if info.is_empty():
		pixels = Image.create(1,1,false,Image.FORMAT_RGBA8)
		pixels.fill(Color(1,0.5,1,1))
	else:
		_why = "Expected a linear UV0 anisotropy map without texture transforms"
		if int(info.get("texCoord",0))!=0 or not info.get("extensions",{}).is_empty():
			return null
		var i := int(info.get("index",-1))
		if i<0 or i>=doc.get("textures",[]).size():
			return null
		var tex: Dictionary = doc.textures[i]
		i = int(tex.get("source",-1))
		if i<0 or i>=doc.get("images",[]).size() or not tex.get("extensions",{}).is_empty():
			return null
		var src: Dictionary = doc.images[i]
		i = int(src.get("bufferView",-1))
		_why = "Expected an embedded PNG of at most four megapixels"
		if i<0 or i>=doc.get("bufferViews",[]).size() or src.get("mimeType")!="image/png":
			return null
		var view: Dictionary = doc.bufferViews[i]
		var start := int(view.get("byteOffset",0))
		var count := int(view.get("byteLength",0))
		if int(view.get("buffer",-1))!=0 or start<0 or count<33 or count>33554432 or start+count>size:
			return null
		stream.seek(offset+start+16)
		stream.big_endian = true
		var w := stream.get_32()
		var h := stream.get_32()
		stream.big_endian = false
		if w<=0 or h<=0 or w>8192 or h>8192 or w*h+_used>MAX_PIXELS:
			return null
		_used+=w*h
		stream.seek(offset+start)
		if pixels.load_png_from_buffer(stream.get_buffer(count))!=OK or pixels.get_width()!=w or pixels.get_height()!=h:
			return null
		pixels.convert(Image.FORMAT_RGBA8)
	var angle := float(ext.get("anisotropyRotation",0))
	if not is_finite(angle):
		_why = "Invalid anisotropy rotation"
		return null
	var data := pixels.get_data()
	var uv := Vector2.RIGHT.rotated(angle)
	for k in range(0,data.size(),4):
		var direction := Vector2(data[k]*2.0-255.0,data[k+1]*2.0-255.0).normalized()
		var rotated := Vector2(direction.x*uv.x-direction.y*uv.y,direction.x*uv.y+direction.y*uv.x)
		data[k] = clampi(roundi((rotated.x+1.0)*127.5),0,255)
		data[k+1] = clampi(roundi((rotated.y+1.0)*127.5),0,255)
		data[k+3] = data[k+2]
		data[k+2] = 0
	var mapped := Image.create_from_data(pixels.get_width(),pixels.get_height(),false,Image.FORMAT_RGBA8,data)
	if mapped.get_width()>1 or mapped.get_height()>1:
		if mapped.generate_mipmaps()!=OK:
			_why = "Could not generate flow texture mipmaps"
			return null
	return mapped

func _post_import(scene: Node) -> Object:
	_used = 0
	var source := get_source_file()
	var file := FileAccess.open(source,FileAccess.READ)
	if not file or file.get_32()!=0x46546c67 or file.get_32()!=2 or file.get_32()!=file.get_length():
		return _fail("Expected a GLB 2.0 scene")
	var n := file.get_32()
	if n<=0 or n>67108864 or n+28>file.get_length() or file.get_32()!=0x4e4f534a:
		return _fail("Invalid JSON section")
	var parsed = JSON.parse_string(file.get_buffer(n).get_string_from_utf8())
	var size := file.get_32()
	if not parsed is Dictionary or file.get_32()!=0x004e4942 or n+28+size>file.get_length():
		return _fail("Invalid buffer")
	var doc: Dictionary = parsed
	var definitions := {}
	var names := {}
	for entry in doc.get("materials",[]):
		var key := str(entry.get("name",""))
		names[key]=int(names.get(key,0))+1
		var ext = entry.get("extensions",{}).get(CHANNEL)
		if ext is Dictionary and float(ext.get("anisotropyStrength",0))>0:
			definitions[key]=ext
	if definitions.is_empty():
		return scene
	for key in definitions:
		if key=="" or names[key]!=1:
			return _fail("Name each material uniquely")
	var nodes := scene.find_children("*","MeshInstance3D",true,false)
	if scene is MeshInstance3D:
		nodes.append(scene)
	var found := {}
	var plans := []
	var flows := {}
	for mesh in nodes:
		if not mesh.mesh:
			continue
		for i in mesh.mesh.get_surface_count():
			var mat: Material = mesh.get_active_material(i)
			if not mat or mat.resource_name not in definitions:
				continue
			if not mat is StandardMaterial3D:
				return _fail("Only StandardMaterial3D imports can receive a flow map")
			var flags: int = mesh.mesh.surface_get_format(i)
			if not (flags & Mesh.ARRAY_FORMAT_TANGENT) or not (flags & Mesh.ARRAY_FORMAT_TEX_UV):
				return _fail("Mesh requires generated tangents and a UV0 layer")
			var key := mat.resource_name
			var ext: Dictionary = definitions[key]
			var strength := float(ext.anisotropyStrength)
			if strength>1 or not is_finite(strength):
				return _fail("Strength must be within 0..1")
			if not flows.has(key):
				var pixels := _image(doc,ext,file,n+28,size)
				if not pixels:
					return _fail(_why)
				flows[key]=ImageTexture.create_from_image(pixels)
			if not found.has(mat):
				plans.append({"material":mat,"strength":strength,"flow":flows[key]})
				found[mat]=true
	file.close()
	if flows.size()!=definitions.size():
		return _fail("A named anisotropic material was not found after import")
	for plan in plans:
		plan.material.anisotropy_enabled = true
		plan.material.anisotropy = plan.strength
		plan.material.anisotropy_flowmap = plan.flow
	return scene
