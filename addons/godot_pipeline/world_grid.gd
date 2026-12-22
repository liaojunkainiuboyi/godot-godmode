extends RefCounted
const Geo = preload("geometry.gd")
const Http = preload("http_bridge.gd")
const DIRS := [Vector2i(1,0),Vector2i(-1,0),Vector2i(0,1),Vector2i(0,-1)]
var floor_at := {}
var blocked := {}
var parent := {}
var widths := Vector2i.ZERO
var start: Vector3
var step: float
var limit: int
var blocks := {}
var hits := {}

func nearest(p: Vector3) -> Vector2i:
	return Vector2i(roundi((p.x-start.x)/step),roundi((p.z-start.z)/step))

func within(k: Vector2i) -> bool:
	return k.x>=0 and k.y>=0 and k.x<widths.x and k.y<widths.y

func route(pos: Vector3,snap: float) -> Dictionary:
	var goal := nearest(pos)
	var row := {"target":Geo.xyz(pos),"reachable":false,"steps":[]}
	if not within(goal):
		row["reason"] = "outside_grid"
		return row
	if not floor_at.has(goal) or not parent.has(goal):
		row["reason"] = blocked.get(goal,"disconnected")
		if hits.has(goal):
			row["blocker"] = hits[goal]
		var distance := INF
		var closest: Vector2i
		for k in parent:
			var d: float = pos.distance_to(floor_at[k])
			if d<distance:
				closest = k
				distance = d
		if is_finite(distance):
			row["closest"] = Geo.xyz(floor_at[closest])
			row["distance"] = distance
		if distance>snap:
			return row
		goal = closest
		row["snapped"] = true
		row["original_reason"] = row.reason
		row.erase("reason")
	if absf(floor_at[goal].y-pos.y)>maxf(step,snap):
		row["reason"] = "wrong_level"
		return row
	var k := goal
	var last := Vector2i.ZERO
	var count := 0
	while k != parent[k]:
		var delta: Vector2i = parent[k]-k
		if delta != last:
			row.steps.append(Geo.xyz(floor_at[k]))
		last = delta
		k = parent[k]
		count += 1
	row.steps.append(Geo.xyz(floor_at[k]))
	row.steps.reverse()
	row["distance_along_grid"] = step*count
	row.reachable = true
	return row

func scan(w) -> Dictionary:
	var o: Dictionary = w.options
	var origin := Geo.v(o.origin)
	step = float(o.get("step",0.5))
	limit = w.limit
	widths = Vector2i(floori(o.size[0]/step)+1,floori(o.size[1]/step)+1)
	if widths.x*widths.y>40000 or step<=0:
		return w.error("Invalid grid")
	var max_step := float(o.get("max_step",0.24))
	var rise := float(o.get("rise",max_step+0.1))
	var drop := float(o.get("floor_drop",0.8))
	start = origin-Vector3(floori(widths.x/2.0)*step,0,floori(widths.y/2.0)*step)
	var seed := nearest(origin)
	var samples := 0
	for y in widths.y:
		for x in widths.x:
			var k := Vector2i(x,y)
			var point := start+Vector3(x*step,0,y*step)
			var hit: Dictionary = w.ray(point+Vector3.UP*rise,point-Vector3.UP*drop,w.exclude,true)
			if not hit:
				blocked[k] = "no_floor"
			elif hit.normal.y < float(o.get("min_normal_y",0.70)):
				blocked[k] = "steep_or_inside"
				hits[k] = w.hit_name(hit)
			elif absf(hit.position.y-origin.y)>maxf(max_step,drop) or hit.position.y-origin.y>max_step:
				blocked[k] = "wrong_height"
				hits[k] = w.hit_name(hit)
			else:
				var body: Dictionary = w.probe(hit.position)
				if body:
					blocked[k] = "clearance"
					hits[k] = w.hit_name(body)
				else:
					floor_at[k] = hit.position
			if hits.has(k):
				blocks[hits[k]] = blocks.get(hits[k],0)+1
			samples += 1
			if samples%650==0:
				await w.host.get_tree().physics_frame
				if Http.aborted(w.ticket):
					return Http.abort_result(w.ticket)
				if not is_instance_valid(w.source):
					return w.error("Source removed")
	var queue := []
	if seed in floor_at:
		queue.append(seed)
		parent[seed] = seed
	var head := 0
	var edges := 0
	var rejected := 0
	while head<queue.size():
		var cur: Vector2i = queue[head]
		head += 1
		for offset in DIRS:
			var key: Vector2i = cur+offset
			if key in parent or not key in floor_at:
				continue
			var a: Vector3 = floor_at[cur]
			var b: Vector3 = floor_at[key]
			edges += 1
			if absf(a.y-b.y)>max_step:
				rejected += 1
				continue
			var lifted := maxf(a.y,b.y)
			a.y = lifted
			b.y = lifted
			if w.sweep(a,b)<0.999:
				rejected += 1
				continue
			queue.append(key)
			parent[key] = cur
		if head%800==0:
			await w.host.get_tree().physics_frame
			if Http.aborted(w.ticket):
				return Http.abort_result(w.ticket)
			if not is_instance_valid(w.source):
				return w.error("Source removed")
	var goals := []
	for t in o.get("targets",[]):
		var row := route(Geo.v(t.pos),float(o.get("snap",0.0)))
		row["name"] = t.get("name","")
		goals.append(row)
	var blockers := []
	for name in blocks:
		blockers.append({"path":name,"cells":blocks[name]})
	blockers.sort_custom(func(a,b): return a.cells>b.cells)
	var grid := []
	var totals := {}
	for y in widths.y:
		var line := ""
		for x in widths.x:
			var k := Vector2i(x,y)
			var reason = blocked.get(k,"")
			if reason:
				totals[reason] = totals.get(reason,0)+1
			line += ("S" if k==seed else ".") if k in parent else ("?" if k in floor_at else (" " if reason=="no_floor" else "#"))
		if o.get("grid",true):
			grid.append(line)
	return {"cells":samples,"walkable":floor_at.size(),"reachable":parent.size(),"disconnected":floor_at.size()-parent.size(),"blocked":blocked.size(),
		"reasons":totals,"checked_edges":edges,"blocked_edges":rejected,"origin_status":blocked.get(seed,"open"),"origin_blocker":hits.get(seed,""),"blockers":blockers.slice(0,limit),
		"targets":goals,"grid":grid,"first":Geo.xyz(start),"step":step,"size":[widths.x,widths.y],"legend":"S origin, . reachable, ? disconnected, # blocked, space no floor"}
