ALTER TABLE shared_signer_approval
  ADD COLUMN source_group_id uuid REFERENCES review_group(id) ON DELETE CASCADE,
  ADD COLUMN permissions text[] NOT NULL DEFAULT ARRAY['view','sign'],
  ADD CONSTRAINT shared_workflow_permission_values CHECK (
    cardinality(permissions) > 0 AND array_position(permissions, NULL) IS NULL
    AND permissions <@ ARRAY['view','import','export','create','add_content','edit','delete_content','delete','sign','return','approve']
  );
CREATE INDEX shared_workflow_source_group ON shared_signer_approval(source_group_id);

-- Work within the caller's RLS role. Restore the destination within the
-- statement, the same way the existing appointment check does.
CREATE FUNCTION shared_workflow_source_permissions(approval uuid) RETURNS text[]
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  destination uuid := current_project_id();
  source record;
  allowed text[];
BEGIN
  IF NOT shared_signer_source_active(approval) THEN RETURN ARRAY[]::text[]; END IF;
  SELECT b.project_id,b.contract_id,b.stakeholder_id,a.source_group_id,a.source_decree,m.user_id,x.selection,a.permissions
    INTO source
    FROM shared_signer_approval a
    JOIN structure_subscription x ON x.id=a.subscription_id AND x.source_id=a.source_id
    JOIN structure_source b ON b.id=a.source_id
    JOIN contract_member m ON m.id=a.appointment_id
    WHERE a.id=approval AND a.project_id=destination;
  IF NOT FOUND THEN RETURN ARRAY[]::text[]; END IF;
  IF source.source_group_id IS NULL THEN RETURN source.permissions; END IF;
  PERFORM set_config('app.project_id',source.project_id::text,true);
  SELECT array_agg(DISTINCT permission) INTO allowed
  FROM review_group g JOIN report_stage s ON s.id=g.stage_id
  CROSS JOIN LATERAL (
    SELECT unnest(gm.permissions) AS permission FROM group_member gm
    WHERE gm.group_id=g.id AND gm.user_id=source.user_id
      AND (source.selection->'workflows') ? (g.id::text || '/' || source.user_id::text)
    UNION ALL
    SELECT p.permission
    FROM group_duty gd JOIN duty d ON d.id=gd.duty_id AND d.active
    JOIN contract_role r ON r.id=d.role_id AND r.stakeholder_id=source.stakeholder_id
    JOIN duty_member dm ON dm.duty_id=d.id AND dm.user_id=source.user_id AND dm.active
    JOIN contract_member m ON m.id=dm.appointment_id AND m.decree=source.source_decree
      AND m.contract_id=source.contract_id AND m.user_id=source.user_id
    CROSS JOIN LATERAL unnest(gd.permissions) AS p(permission)
    WHERE gd.group_id=g.id AND appointment_active(m.id)
      AND (NOT dm.temporary OR CURRENT_DATE BETWEEN dm.starts_on AND dm.ends_on)
      AND cardinality(gd.pages)=0 AND cardinality(gd.scope)=0 AND jsonb_array_length(d.form_rules)=0
      AND (source.selection->'roles') ? d.id::text
      AND (source.selection->'workflows') ? (g.id::text || '/' || d.id::text)
      AND (source.selection->'workflows') ? (g.id::text || '/' || d.id::text || '/' || source.user_id::text)
      AND (dm.permissions IS NULL OR p.permission=ANY(dm.permissions))
  ) grants
  WHERE g.id=source.source_group_id
    AND (source.selection->'workflows') ? g.id::text
    AND (source.selection->'workflows') ? s.id::text
    AND (source.selection->'workflows') ? s.workflow_id::text
    AND permission=ANY(source.permissions);
  PERFORM set_config('app.project_id',destination::text,true);
  RETURN COALESCE(allowed,ARRAY[]::text[]);
END;
$$;
