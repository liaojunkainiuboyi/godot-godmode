extends RefCounted
# Same-process checkpoints. Only selected plain values are copied. Resource,
# Object, and server-internal state cannot safely be serialized generically.
const Server = preload("http_bridge.gd")
const Codec = preload("variant_codec.gd")
const LIMIT_BYTES := 16777216
const MAX_CHECKPOINTS := 16
var host: Node
var checkpoints := {}

func _init(node: Node) -> void:
	host = node

func _invalid(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

func _node(path: String) -> Node:
	var tree := host.get_tree()
	if path.begins_with("/root"):
		return host.server.find_node(tree.root, path)
	return host.server.find_node(tree.current_scene, path)

func _numeric(v: Variant) -> bool:
	return v is int or v is float

func probe(c: Dictionary, depth := 0) -> Dictionary:
	if depth > 6:
		return _invalid("Predicate nesting exceeds six levels")
	for group in ["all","any"]:
		if not c.has(group):
			continue
		var tests: Array = c[group]
		if tests.is_empty() or tests.size() > 32:
			return _invalid("Expected 1-32 predicates")
		var rows := []
		var matched: bool = group == "all"
		for test in tests:
			if not test is Dictionary:
				return _invalid("Bad predicate")
			var sub := probe(test, depth+1)
			if sub.has("errorCode"):
				return sub
			rows.append(sub)
			matched = (matched and sub.matched) if group == "all" else (matched or sub.matched)
		return {"matched":matched, "results":rows}
	var op: String = c.get("op","eq")
	var prop: String = c.get("prop","")
	var path: String = c.get("path",".")
	var expected: Variant = Codec.decode(c.get("value"))
	var actual: Variant = null
	if c.has("metric"):
		var metrics: Dictionary = host._perf()
		if not metrics.has(c.metric):
			return _invalid("Unknown performance monitor: " + str(c.metric))
		actual = metrics[c.metric]
	else:
		var node := _node(path)
		if op in ["exists","missing"]:
			return {"path":path,"matched":(node != null) == (op == "exists"),"exists":node != null}
		if node == null:
			return {"path":path,"matched":false,"exists":false}
		if prop.is_empty() or prop not in node:
			return _invalid("Property does not exist: " + path + " / " + prop)
		actual = node.get(prop)
		if c.has("component"):
			var component: String = c.component
			if actual is Dictionary and actual.has(component):
				actual = actual[component]
			elif (actual is Vector2 or actual is Vector2i or actual is Vector3 or actual is Vector3i or actual is Vector4 or actual is Vector4i) and component in ["x","y","z","w"]:
				var dim := 2 if actual is Vector2 or actual is Vector2i else (3 if actual is Vector3 or actual is Vector3i else 4)
				if ["x","y","z","w"].find(component) >= dim:
					return _invalid("Missing vector component")
				actual = actual[component]
			else:
				return _invalid("Invalid predicate component")
	var matched := false
	var tol := float(c.get("tolerance",0.0))
	if tol < 0.0 or not c.has("value"):
		return _invalid("Expected value and optional non-negative tolerance")
	if op in ["eq","ne"]:
		if _numeric(actual) and _numeric(expected):
			matched = absf(float(actual)-float(expected)) <= tol
		elif typeof(actual) == typeof(expected) or actual == null or expected == null:
			matched = actual == expected
		elif actual is StringName and expected is String:
			matched = str(actual) == expected
		if op == "ne":
			matched = not matched
	elif op == "contains" and actual is String and expected is String:
		matched = actual.contains(expected)
	elif op in ["lt","lte","gt","gte"] and _numeric(actual) and _numeric(expected):
		match op:
			"lt": matched = actual < expected
			"lte": matched = actual <= expected
			"gt": matched = actual > expected
			"gte": matched = actual >= expected
	else:
		return _invalid("Unsupported operator or operand type: " + op)
	return {"matched":matched,"path":path,"prop":prop,"actual":actual,"expected":expected,"op":op}

func wait_for(p: Dictionary) -> Dictionary:
	var start := Time.get_ticks_msec()
	var budget := int(p.get("wait_ms",5000))
	var samples := 0
	while true:
		if Server.aborted(p._gp):
			return Server.abort_result(p._gp)
		var row := probe(p.condition)
		samples += 1
		if row.has("errorCode"):
			return row
		row["elapsed_ms"] = Time.get_ticks_msec() - start
		row["samples"] = samples
		if row.matched:
			return row
		if row.elapsed_ms >= budget:
			row["errorCode"] = "TIMEOUT"
			row["message"] = "Condition did not match before wait_ms"
			return row
		await host.get_tree().process_frame
	return _invalid("Invalid wait")

func _plain(value: Variant, depth := 0) -> bool:
	if depth > 12 or typeof(value) in [TYPE_OBJECT,TYPE_SIGNAL,TYPE_CALLABLE,TYPE_RID]:
		return false
	if value is Array or value is Dictionary:
		if value.size() > 65536:
			return false
		for key in value:
			if not _plain(key,depth+1) or (value is Dictionary and not _plain(value[key],depth+1)):
				return false
	return true

func _defaults(scene: Node) -> Array:
	var targets := []
	var nodes := [scene]
	nodes.append_array(scene.find_children("*","",true,false))
	for n in nodes:
		var props := []
		if n is Node2D or n is Node3D:
			props.append("transform")
			props.append("visible")
		if n is CharacterBody2D or n is CharacterBody3D:
			props.append("velocity")
		if n is RigidBody2D or n is RigidBody3D:
			props.append_array(["linear_velocity","angular_velocity","sleeping"])
		if n is Label:
			props.append("text")
		if n is BaseButton:
			props.append("disabled")
		if n.get_script() != null:
			for field in n.get_property_list():
				if field.usage & PROPERTY_USAGE_SCRIPT_VARIABLE and not field.usage & PROPERTY_USAGE_READ_ONLY and field.name not in props:
					props.append(str(field.name))
		if not props.is_empty():
			targets.append({"path":str(n.get_path()),"props":props})
	return targets

func _snapshot(p: Dictionary) -> Dictionary:
	var scene := host.get_tree().current_scene
	if scene == null:
		return _invalid("Scene is not ready")
	if checkpoints.size() >= MAX_CHECKPOINTS and not checkpoints.has(p.name):
		return _invalid("Drop a snapshot before adding another")
	var targets: Array = p.targets if p.has("targets") else _defaults(scene)
	if targets.is_empty() or targets.size() > 5000:
		return _invalid("Select between 1 and 5000 nodes")
	var entries := []
	var skipped := []
	var bytes := 0
	for key in checkpoints:
		if key != p.name:
			bytes += int(checkpoints[key].bytes)
	var used := bytes
	for target in targets:
		var node := _node(target.path)
		if node == null:
			return _invalid("Unknown snapshot node " + str(target.path))
		var fields := {}
		for f in node.get_property_list():
			fields[f.name] = f
		for prop in target.props:
			if not fields.has(prop) or fields[prop].usage & PROPERTY_USAGE_READ_ONLY or prop in ["script","owner","name","process_mode"]:
				return _invalid("Not writable: " + str(target.path) + " / " + str(prop))
			var value: Variant = node.get(prop)
			var rng := value is RandomNumberGenerator
			if rng:
				value = [value.seed,value.state]
			elif not _plain(value) or fields[prop].type == TYPE_OBJECT:
				if p.has("targets"):
					return _invalid("Unsupported object property: " + str(prop))
				skipped.append(str(node.get_path())+":"+str(prop))
				continue
			var data := var_to_bytes(value)
			bytes += data.size() + 96 + str(prop).length()
			if bytes > LIMIT_BYTES or entries.size() >= 20000:
				return _invalid("Snapshot exceeds budget; select fewer properties")
			entries.append({"node":node.get_instance_id(),"path":str(node.get_path()),"prop":prop,"bytes":data,
				"rng":rng,"type":fields[prop].type})
	var info := {"name":p.name,"scene":scene.scene_file_path,"properties":entries.size(),"bytes":bytes-used,
		"skipped_count":skipped.size(),"skipped":skipped.slice(0,16),"seed":host._last_seed,
		"physics_tick":host._physics,"timescale":Engine.time_scale,"paused":host.get_tree().paused}
	checkpoints[p.name] = {"entries":entries,"scene_id":scene.get_instance_id(),"bytes":bytes-used,"info":info}
	return info

func _restore(p: Dictionary) -> Dictionary:
	var tree := host.get_tree()
	var cp: Dictionary = checkpoints.get(p.name,{})
	if cp.is_empty() or tree.current_scene == null or tree.current_scene.get_instance_id() != cp.scene_id:
		return _invalid("Unknown snapshot or scene was replaced")
	# Preflight every target before the first write. Never retarget a new node
	# with the same path. Keep the clock monotonic even when restoring game state.
	var fields := {}
	for e in cp.entries:
		var node := _node(e.path)
		if node == null or node.get_instance_id() != e.node:
			return _invalid("Node replaced or removed: "+str(e.path))
		if not fields.has(e.node):
			var props := {}
			for field in node.get_property_list():
				props[field.name] = field
			fields[e.node] = props
		var field: Dictionary = fields[e.node].get(e.prop,{})
		if field.is_empty() or field.type != e.type or field.usage & PROPERTY_USAGE_READ_ONLY or (e.rng and not node.get(e.prop) is RandomNumberGenerator):
			return _invalid("Incompatible property after reload: "+str(e.prop))
	var errors: int = host.server.logger.error_count
	tree.paused = true
	Engine.time_scale = cp.info.timescale
	if p.get("reseed",false) and cp.info.seed != null:
		host._last_seed = int(cp.info.seed)
		seed(host._last_seed)
	var count := 0
	for e in cp.entries:
		var node := instance_from_id(e.node) as Node
		if node == null:
			return {"errorCode":"RESTORE_FAILED","message":"A setter freed another target","applied":count}
		var value: Variant = bytes_to_var(e.bytes)
		if e.rng:
			var rng: RandomNumberGenerator = node.get(e.prop)
			rng.seed = value[0]
			rng.state = value[1]
		else:
			node.set(e.prop,value)
		count += 1
		if host.server.logger.error_count != errors:
			return {"errorCode":"RESTORE_FAILED","message":"Property setter reported an error","applied":count,
				"details":host.server.logger.errors_after(errors)}
	tree.paused = not p.get("resume",false)
	return {"name":p.name,"restored":count,"paused":tree.paused,"reseeded":p.get("reseed",false) and cp.info.seed != null}

func run(method: String, p: Dictionary) -> Dictionary:
	match method:
		"runtime.assert":
			var row := probe(p.condition)
			if not row.has("errorCode") and not row.matched:
				row["errorCode"] = "ASSERTION_FAILED"
				row["message"] = "Runtime predicate was false"
			return row
		"runtime.snapshot": return _snapshot(p)
		"runtime.restore": return _restore(p)
		"runtime.snapshots":
			var items := []
			for key in checkpoints:
				items.append(checkpoints[key].info)
			return {"snapshots":items,"count":items.size()}
		"runtime.drop_snapshot": return {"deleted":checkpoints.erase(p.name)}
		"runtime.seed":
			host._last_seed = int(p.seed)
			seed(host._last_seed)
			return {"seed":host._last_seed}
	return _invalid("Unknown state operation")
