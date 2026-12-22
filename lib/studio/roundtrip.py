# Sent exclusively to a running, locked Blender GUI through submit_job.
# 'opts' is decoded JSON from the trusted client. Never run as standalone bpy.
import bpy
from mathutils import Vector
from pathlib import Path
import json, math, os
ctx = bpy.context
win = ctx.window
assert win is not None and not bpy.app.background and any(a.type == 'VIEW_3D' for a in win.screen.areas), 'Live VIEW_3D required'
assert ctx.mode == 'OBJECT', 'Leave edit or pose mode before exporting'
original = win.scene
original_path = bpy.data.filepath
original_selection = list(ctx.selected_objects)
original_layer = win.view_layer
original_active = original_layer.objects.active
folder = Path(opts['dir'])
stage_name = opts['stage']
source = opts.get('source')
keep = opts.get('keep', False)
result = dict(blender=bpy.app.version_string, gui=True, scene=original.name, units=original.unit_settings.scale_length, objects=[], materials=[], renders=[], meshes=[], warnings=[])
registered = {}
kinds = ['objects','collections','meshes','cameras','lights','armatures','actions','materials','images','textures','worlds','node_groups','shape_keys','curves']
for kind in kinds:
    registered[kind] = {x.as_pointer() for x in getattr(bpy.data,kind)}
def enum_value(op, key, wanted):
    enums = {e.identifier for e in op.get_rna_type().properties[key].enum_items}
    if not enums and key=='export_format':
        import sys
        plugin=bpy.types.Operator.bl_rna_get_subclass_py(op.idname())
        module=sys.modules.get(plugin.__module__) if plugin else None
        if module and hasattr(module,'get_format_items'):
            enums={item[0] for item in module.get_format_items(ctx.scene,ctx)}
    assert wanted in enums, str((key,wanted,enums))
    return wanted
def selected_roots():
    if opts.get('collection'):
        coll = bpy.data.collections.get(opts['collection'])
        assert coll is not None, 'Collection not found'
        roots = list(coll.all_objects)
    elif opts.get('names'):
        roots = [original.objects[name] for name in opts['names']]
    else:
        roots = original_selection
    assert roots, 'Select objects, name a collection or supply an existing GLB'
    items = list(dict.fromkeys([x for obj in roots for x in [obj,*obj.children_recursive]]))
    for obj in list(items):
        rig = obj.find_armature() if obj.type == 'MESH' else None
        if rig and rig not in items:
            items.append(rig)
        parent = obj.parent
        while parent:
            if parent not in items:
                items.append(parent)
            parent = parent.parent
    return items
def preserve_weight_leaf_names(objects):
    # Blender's move_skinned_meshes can split a weight-only leaf into an
    # empty and a sibling mesh. Keep the animation target on the exact GLB
    # node name. Only isolated imported leaves with an unambiguous match.
    skipped=set()
    result['skin_name_fixes']=[]
    for binding in opts.get('shape_leaves',[]):
        node=binding['node']
        holder=next((x for x in objects if x.name==node),None)
        if not holder or holder.type!='EMPTY' or holder.children or holder.animation_data or holder.constraints:
            continue
        items=[x for x in objects if x.type=='MESH' and x.data.name==binding['mesh'] and x.parent==holder.parent and x.find_armature() and x.data.shape_keys]
        if len(items)!=1 or len([b for b in opts['shape_leaves'] if b['mesh']==binding['mesh']])!=1:
            continue
        mesh=items[0]
        before=mesh.name
        holder.name=stage_name+'_display'
        mesh.name=node
        assert mesh.name==node,'Unexpected Blender name collision'
        result['skin_name_fixes'].append(dict(mesh=mesh.data.name,before=before,after=mesh.name,excluded_empty=holder.name))
        skipped.add(holder)
    return [x for x in objects if x not in skipped]
def bbox(objects):
    deps = ctx.evaluated_depsgraph_get()
    corners=[]
    for obj in objects:
        if obj.type != 'MESH':
            continue
        ev=obj.evaluated_get(deps)
        corners.extend(ev.matrix_world @ Vector(c) for c in ev.bound_box)
    assert corners,'No drawable mesh'
    low=Vector([min(c[i] for c in corners) for i in range(3)])
    high=Vector([max(c[i] for c in corners) for i in range(3)])
    assert all(math.isfinite(x) for x in (*low,*high)) and (high-low).length>0,'Degenerate asset'
    return low, high
def inspect_items(objects):
    materials=set()
    for obj in objects:
        result['objects'].append(dict(name=obj.name,type=obj.type,parent=obj.parent.name if obj.parent else None))
        if obj.type!='MESH':
            continue
        data=obj.data
        keys=[k.name for k in data.shape_keys.key_blocks][1:] if data.shape_keys else []
        result['meshes'].append(dict(name=obj.name,mesh=data.name,vertices=len(data.vertices),faces=len(data.polygons),
            triangles=sum(max(0,len(p.vertices)-2) for p in data.polygons),uv_layers=len(data.uv_layers),
            morphs=keys,modifiers=[m.type for m in obj.modifiers if m.show_render]))
        materials.update(m for m in data.materials if m)
    for mat in sorted(materials,key=lambda x:x.name):
        nodes=list(mat.node_tree.nodes) if mat.node_tree else []
        result['materials'].append(dict(name=mat.name,images=sorted(set(n.image.name for n in nodes if n.type=='TEX_IMAGE' and n.image))))
    return materials
def revise(mats):
    e=opts.get('edits')
    if not e:
        return
    assert source,'PBR edits are limited to an isolated source import'
    picked=[m for m in mats if not e.get('material') or m.name==e['material']]
    assert picked,'No matching material'
    result['changes']=[]
    for mat in picked:
        assert mat.as_pointer() not in registered['materials'], 'Refuse edits to a pre-existing material'
        node=next((n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED'),None)
        assert node,'No Principled shader'
        for key,socket in [('roughness','Roughness'),('metallic','Metallic'),('base_color','Base Color')]:
            if key not in e:
                continue
            sock=node.inputs[socket]
            before=list(sock.default_value) if key=='base_color' else float(sock.default_value)
            if sock.is_linked:
                link=sock.links[0].from_socket
                upstream=link.node
                if key=='base_color':
                    if upstream.type=='MIX' and upstream.data_type=='RGBA' and upstream.blend_type=='MULTIPLY' and not upstream.inputs[7].is_linked:
                        mx=upstream
                    else:
                        mx=mat.node_tree.nodes.new('ShaderNodeMix')
                        mx.data_type='RGBA'
                        mx.blend_type='MULTIPLY'
                        mx.inputs[0].default_value=1.0
                        mat.node_tree.links.new(link,mx.inputs[6])
                        mat.node_tree.links.new(mx.outputs[2],sock)
                    mx.inputs[7].default_value=e[key]
                else:
                    if upstream.type=='MATH' and upstream.operation=='MULTIPLY' and not upstream.inputs[1].is_linked:
                        mx=upstream
                    else:
                        mx=mat.node_tree.nodes.new('ShaderNodeMath')
                        mx.operation='MULTIPLY'
                        mat.node_tree.links.new(link,mx.inputs[0])
                        mat.node_tree.links.new(mx.outputs[0],sock)
                    mx.inputs[1].default_value=e[key]
            else:
                sock.default_value=e[key]
            if key=='base_color' and e[key][3]!=1:
                assert not node.inputs['Alpha'].is_linked,'Linked alpha must be preserved'
                node.inputs['Alpha'].default_value=e[key][3]
                mat.surface_render_method='DITHERED'
            result['changes'].append(dict(material=mat.name,slot=key,old=before,new=e[key]))
def preview(scene,lo,hi):
    mid=(hi+lo)*0.5
    span=max(.05,(hi-lo).length)
    camera=bpy.data.cameras.new(stage_name+'_lens')
    cam=bpy.data.objects.new(stage_name+'_cam',camera)
    scene.collection.objects.link(cam)
    camera.type='ORTHO'
    camera.clip_start=max(.0001,span/10000)
    camera.clip_end=span*50
    scene.camera=cam
    world=bpy.data.worlds.new(stage_name+'_world')
    world.use_nodes=True
    bg=next(n for n in world.node_tree.nodes if n.type=='BACKGROUND')
    bg.inputs[0].default_value=(0.48,0.54,0.63,1)
    bg.inputs[1].default_value=.55
    scene.world=world
    for idx,v in enumerate([(1,-1,1.4),(-1.3,-.5,.7),(.35,1.1,1.5)]):
        light=bpy.data.lights.new(stage_name+'_light'+str(idx),'AREA')
        light.energy=span*span*[55,27,60][idx]
        light.shape='DISK'
        light.size=span*1.5
        ob=bpy.data.objects.new(light.name,light)
        scene.collection.objects.link(ob)
        ob.location=mid+Vector(v)*span
        ob.rotation_euler=(mid-ob.location).to_track_quat('-Z','Y').to_euler()
    scene.render.engine='CYCLES'
    scene.cycles.device='CPU'
    scene.cycles.samples=6
    scene.cycles.use_denoising=True
    scene.render.threads_mode='FIXED'
    scene.render.threads=max(1,min(8,(os.cpu_count() or 4)//2))
    scene.render.resolution_x=720
    scene.render.resolution_y=640
    scene.render.resolution_percentage=100
    scene.render.image_settings.file_format='PNG'
    for label,offset,aim,zoom in [('front',(1.1,-1.6,.96),mid,1.02),('rear',(-1.4,1,.65),mid,1.02),
                                  ('detail',(1.2,-1.5,.55),mid+Vector((0,0,(hi.z-lo.z)*.30)),.46)]:
        cam.location=aim+Vector(offset)*span
        cam.rotation_euler=(aim-cam.location).to_track_quat('-Z','Y').to_euler()
        camera.ortho_scale=span*zoom
        file=folder/(label+'.png')
        scene.render.filepath=str(file)
        assert 'FINISHED' in bpy.ops.render.render(scene=scene.name,write_still=True)
        assert file.is_file() and file.stat().st_size>1000
        result['renders'].append(str(file))
stage=None
success=False
try:
    if source:
        stage=bpy.data.scenes.new(stage_name)
        assert stage.name==stage_name
        win.scene=stage
        assert ctx.scene==stage
        if opts.get('animation_fps'):
            stage.render.fps=opts['animation_fps']
            stage.render.fps_base=1.0
        result['import_fps']=stage.render.fps
        option=dict(filepath=source,import_pack_images=True,merge_vertices=False,import_select_created_objects=True)
        importer=bpy.ops.import_scene.gltf
        if 'disable_bone_shape' in importer.get_rna_type().properties:
            # The display Icosphere is hidden by the importer and is not part of the GLB.
            option['disable_bone_shape']=True
        result['import_options']={k:v for k,v in option.items() if k!='filepath'}
        assert 'FINISHED' in importer(**option)
        objects=list(stage.objects)
        assert all(x.as_pointer() not in registered['objects'] for x in objects)
        objects=preserve_weight_leaf_names(objects)
    else:
        objects=selected_roots()
    if len(objects)>4096:
        raise ValueError('Export selection exceeds 4096 objects')
    ctx.view_layer.update()
    lo,hi=bbox(objects)
    result.update(min=list(lo),max=list(hi),dimensions=list(hi-lo))
    materials=inspect_items(objects)
    revise(materials)
    if any('CORRECTIVE_SMOOTH' in x['modifiers'] for x in result['meshes']):
        raise RuntimeError('Bake Corrective Smooth to verified shape keys and disable the modifier before export')
    if opts.get('blend_copy'):
        copy=folder/'source.blend'
        if stage:
            bpy.data.libraries.write(str(copy),{stage},fake_user=True,compress=True)
        else:
            bpy.data.libraries.write(str(copy),set(objects),fake_user=True,compress=True)
        assert copy.is_file() and copy.stat().st_size>64 and bpy.data.filepath==original_path
        result['blend_copy']=str(copy)
    if not opts.get('receive_only'):
        for x in list(ctx.selected_objects):
            x.select_set(False)
        for obj in objects:
            assert obj.name in ctx.view_layer.objects and obj.visible_get() and not obj.hide_select, 'Object inaccessible in view layer: '+obj.name
            obj.select_set(True)
        ctx.view_layer.objects.active=objects[0]
        file=folder/(opts['label']+'.glb')
        op=bpy.ops.export_scene.gltf
        props=op.get_rna_type().properties
        args=dict(filepath=str(file),check_existing=False,export_format=enum_value(op,'export_format','GLB'),
            use_selection=True,use_active_scene=True,export_yup=True,export_apply=False,export_texcoords=True,
            export_normals=True,export_morph=True,export_skins=True,export_materials=enum_value(op,'export_materials','EXPORT'),
            export_cameras=opts.get('cameras',False),export_lights=opts.get('lights',False),export_animations=opts.get('animations',True))
        if 'export_tangents' in props:
            args['export_tangents']=bool(opts.get('tangents'))
        if 'export_pointer_animation' in props:
            args['export_pointer_animation']=False
        result['export_options']={k:v for k,v in args.items() if k!='filepath'}
        assert 'FINISHED' in op(**args)
        assert file.is_file() and file.stat().st_size>60
        result['path']=str(file)
    if opts.get('preview'):
        if stage:
            preview(stage,lo,hi)
        else:
            stage=bpy.data.scenes.new(stage_name)
            for obj in objects:
                stage.collection.objects.link(obj)
            win.scene=stage
            preview(stage,lo,hi)
    if stage and keep:
        stage["gp_stage"]=opts['stage']
        result['owned_ids']={kind:[x.session_uid for x in getattr(bpy.data,kind) if x.as_pointer() not in registered[kind]] for kind in kinds}
    result['private_scene']=stage.name if (stage and keep) else None
    success=True
finally:
    win.scene=original
    if win.view_layer!=original_layer:
        win.view_layer=original_layer
    if not source:
        for obj in list(ctx.selected_objects):
            obj.select_set(False)
        for obj in original_selection:
            obj.select_set(True)
        original_layer.objects.active=original_active
    assert bpy.data.filepath==original_path
    if stage and (not success or not keep):
        # Only the private scene and its newly created datablocks are eligible.
        bpy.data.scenes.remove(stage)
        for _ in range(5):
            count=0
            for kind in kinds:
                group=getattr(bpy.data,kind)
                for block in list(group):
                    if block.as_pointer() not in registered[kind] and block.users==0 and hasattr(group,'remove'):
                        try:
                            group.remove(block)
                            count+=1
                        except (RuntimeError,TypeError):
                            pass
            if not count:
                break
    result['restored']=win.scene==original and ctx.view_layer.objects.active==original_active and set(ctx.selected_objects)==set(original_selection)
assert result['restored']
receipt=folder/'blender.json'
receipt.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
