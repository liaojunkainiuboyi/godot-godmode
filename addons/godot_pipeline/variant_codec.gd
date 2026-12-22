@tool
extends RefCounted

# Keep common records readable. Godot's native tags preserve exact compound types.
const NATIVE := ["Vector2","Vector2i","Vector3","Vector3i","Vector4","Vector4i","Rect2","Rect2i","Basis","Transform2D","Transform3D","Projection","Plane","Quaternion","AABB","Color","PackedByteArray","PackedInt32Array","PackedInt64Array","PackedFloat32Array","PackedFloat64Array","PackedStringArray","PackedVector2Array","PackedVector3Array","PackedVector4Array","PackedColorArray"]

# Exact mode preserves numeric subtypes even after JSON.parse_string turns
# untagged numbers into floats. RPC records use readable JSON scalars.
static var _handles: Dictionary = {}
static func encode(v: Variant, exact := true, depth := 0) -> Variant:
	if depth > 100:
		return {"$truncated": true}
	match typeof(v):
		TYPE_NIL, TYPE_BOOL, TYPE_STRING:
			return v
		TYPE_INT:
			if exact or v > 9007199254740991 or v < -9007199254740991:
				return {"$native": JSON.from_native(v)}
			return v
		TYPE_FLOAT:
			if exact or not is_finite(v):
				return {"$binary": Marshalls.variant_to_base64(v,false)}
			return v
		TYPE_OBJECT:
			if not is_instance_valid(v):
				return null
			var ref := {"$object":str(v.get_instance_id()), "class":v.get_class()}
			if v is Node and v.is_inside_tree():
				ref.path = str(v.get_path())
			if v is Resource:
				ref.resource_path = v.resource_path
			return ref
		TYPE_ARRAY:
			if v.is_typed() and v.get_typed_builtin() != TYPE_OBJECT:
				return {"$binary":Marshalls.variant_to_base64(v, false)}
			var a := []
			for item in v:
				a.append(encode(item, exact, depth+1))
			return a
		TYPE_DICTIONARY:
			var d := {}
			var plain: bool = not v.is_typed() and not (v.has("type") and v.has("args"))
			for k in v:
				if typeof(k) != TYPE_STRING or str(k).begins_with("$"):
					plain = false
			if v.is_typed() and v.get_typed_key_builtin()!=TYPE_OBJECT and v.get_typed_value_builtin()!=TYPE_OBJECT:
				return {"$binary":Marshalls.variant_to_base64(v,false)}
			if not plain:
				var pairs := []
				for k in v:
					pairs.append([encode(k,true,depth+1),encode(v[k],exact,depth+1)])
				return {"$pairs":pairs, "key_type":v.get_typed_key_builtin(),"value_type":v.get_typed_value_builtin()}
			for k in v:
				d[k] = encode(v[k], exact, depth+1)
			return d
		TYPE_RID, TYPE_CALLABLE, TYPE_SIGNAL:
			# Live handles are process-bound. Keep a bounded session table.
			var id := Crypto.new().generate_random_bytes(16).hex_encode()
			if _handles.size() >= 256:
				_handles.erase(_handles.keys()[0])
			_handles[id] = v
			return {"$handle":id,"type":type_string(typeof(v))}
		TYPE_PACKED_INT64_ARRAY, TYPE_PACKED_FLOAT64_ARRAY, TYPE_PACKED_FLOAT32_ARRAY:
			return {"$binary":Marshalls.variant_to_base64(v, false)}
		_:
			var native: Variant = JSON.from_native(v)
			return native if native is Dictionary else {"$native":native}

static func decode(v: Variant) -> Variant:
	if v is Array:
		var a := []
		for item in v:
			a.append(decode(item))
		return a
	if v is Dictionary:
		if v.has("$handle"):
			return _handles.get(v["$handle"])
		if v.has("$object"):
			return instance_from_id(int(v["$object"]))
		if v.has("$native"):
			return JSON.to_native(v["$native"], false)
		if v.has("$binary"):
			return Marshalls.base64_to_variant(v["$binary"])
		if v.has("$pairs"):
			var pairs := {}
			for pair in v["$pairs"]:
				pairs[decode(pair[0])] = decode(pair[1])
			return Dictionary(pairs, int(v.get("key_type",0)), &"", null, int(v.get("value_type",0)), &"", null)
		if v.get("type") in NATIVE and v.has("args"):
			return JSON.to_native(v,false)
		var d := {}
		for k in v:
			d[k] = decode(v[k])
		return d
	return v
