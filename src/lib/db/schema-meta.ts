export type ColumnType =
  | 'uuid'
  | 'text'
  | 'int4'
  | 'int8'
  | 'numeric'
  | 'bool'
  | 'timestamptz'
  | 'date'
  | 'jsonb'
  | 'json'
  | '_text'
  | '_uuid'
  | 'account_role_enum'
  | 'tsvector'
  | 'vector';

export interface RelationMeta {
  kind: 'many-to-one' | 'one-to-many';
  target: string;
  localCol: string;
  remoteCol: string;
  fkName?: string;
}

export interface RpcMeta {
  params: Record<string, string>;
  returns: 'void' | 'scalar' | 'json' | 'rows' | 'single-composite-row';
  browserAllowed: boolean;
}

/**
 * Authoritative schema metadata for all `public` tables in WACRM.
 * Used for strict identifier allow-listing, parameter type casting,
 * result normalization, and relational embeds.
 */
export const TABLE_COLUMNS: Record<string, Record<string, ColumnType>> = {
  account_invitations: {
    id: 'uuid',
    account_id: 'uuid',
    token_hash: 'text',
    role: 'account_role_enum',
    created_by_user_id: 'uuid',
    label: 'text',
    created_at: 'timestamptz',
    expires_at: 'timestamptz',
    accepted_at: 'timestamptz',
    accepted_by_user_id: 'uuid',
  },
  accounts: {
    id: 'uuid',
    name: 'text',
    owner_user_id: 'uuid',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    default_currency: 'text',
    reply_target_minutes: 'int4',
  },
  ai_configs: {
    id: 'uuid',
    account_id: 'uuid',
    created_by: 'uuid',
    provider: 'text',
    model: 'text',
    api_key: 'text',
    system_prompt: 'text',
    is_active: 'bool',
    auto_reply_enabled: 'bool',
    auto_reply_max_per_conversation: 'int4',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    embeddings_api_key: 'text',
    handoff_agent_id: 'uuid',
    base_url: 'text',
  },
  ai_knowledge_chunks: {
    id: 'uuid',
    document_id: 'uuid',
    account_id: 'uuid',
    chunk_index: 'int4',
    content: 'text',
    fts: 'tsvector',
    embedding: 'vector',
    created_at: 'timestamptz',
  },
  ai_knowledge_documents: {
    id: 'uuid',
    account_id: 'uuid',
    created_by: 'uuid',
    title: 'text',
    content: 'text',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
  },
  ai_usage_log: {
    id: 'uuid',
    account_id: 'uuid',
    conversation_id: 'uuid',
    mode: 'text',
    provider: 'text',
    model: 'text',
    prompt_tokens: 'int4',
    completion_tokens: 'int4',
    total_tokens: 'int4',
    created_at: 'timestamptz',
  },
  api_keys: {
    id: 'uuid',
    account_id: 'uuid',
    created_by: 'uuid',
    name: 'text',
    key_prefix: 'text',
    key_hash: 'text',
    scopes: '_text',
    last_used_at: 'timestamptz',
    expires_at: 'timestamptz',
    revoked_at: 'timestamptz',
    created_at: 'timestamptz',
  },
  automation_logs: {
    id: 'uuid',
    automation_id: 'uuid',
    user_id: 'uuid',
    contact_id: 'uuid',
    trigger_event: 'text',
    steps_executed: 'jsonb',
    status: 'text',
    error_message: 'text',
    created_at: 'timestamptz',
    account_id: 'uuid',
  },
  automation_pending_executions: {
    id: 'uuid',
    automation_id: 'uuid',
    user_id: 'uuid',
    contact_id: 'uuid',
    log_id: 'uuid',
    parent_step_id: 'uuid',
    branch: 'text',
    next_step_position: 'int4',
    context: 'jsonb',
    status: 'text',
    run_at: 'timestamptz',
    created_at: 'timestamptz',
    account_id: 'uuid',
    claimed_at: 'timestamptz',
    parked_step_id: 'uuid',
  },
  automation_steps: {
    id: 'uuid',
    automation_id: 'uuid',
    parent_step_id: 'uuid',
    branch: 'text',
    step_type: 'text',
    step_config: 'jsonb',
    position: 'int4',
    created_at: 'timestamptz',
  },
  automations: {
    id: 'uuid',
    user_id: 'uuid',
    name: 'text',
    description: 'text',
    trigger_type: 'text',
    trigger_config: 'jsonb',
    is_active: 'bool',
    execution_count: 'int4',
    last_executed_at: 'timestamptz',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    account_id: 'uuid',
  },
  broadcast_recipients: {
    id: 'uuid',
    broadcast_id: 'uuid',
    contact_id: 'uuid',
    status: 'text',
    sent_at: 'timestamptz',
    delivered_at: 'timestamptz',
    read_at: 'timestamptz',
    replied_at: 'timestamptz',
    error_message: 'text',
    created_at: 'timestamptz',
    whatsapp_message_id: 'text',
    template_params: 'jsonb',
  },
  broadcasts: {
    id: 'uuid',
    user_id: 'uuid',
    name: 'text',
    template_name: 'text',
    template_language: 'text',
    template_variables: 'jsonb',
    audience_filter: 'jsonb',
    scheduled_at: 'timestamptz',
    status: 'text',
    total_recipients: 'int4',
    sent_count: 'int4',
    delivered_count: 'int4',
    read_count: 'int4',
    replied_count: 'int4',
    failed_count: 'int4',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    account_id: 'uuid',
    delivery_locked_at: 'timestamptz',
    delivery_lease_until: 'timestamptz',
  },
  contact_custom_values: {
    id: 'uuid',
    contact_id: 'uuid',
    custom_field_id: 'uuid',
    value: 'text',
    created_at: 'timestamptz',
  },
  contact_notes: {
    id: 'uuid',
    contact_id: 'uuid',
    user_id: 'uuid',
    note_text: 'text',
    created_at: 'timestamptz',
    account_id: 'uuid',
  },
  contact_tags: {
    id: 'uuid',
    contact_id: 'uuid',
    tag_id: 'uuid',
    created_at: 'timestamptz',
  },
  contacts: {
    id: 'uuid',
    user_id: 'uuid',
    phone: 'text',
    name: 'text',
    email: 'text',
    company: 'text',
    avatar_url: 'text',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    account_id: 'uuid',
    phone_normalized: 'text',
    wa_user_id: 'text',
    wa_parent_user_id: 'text',
    wa_username: 'text',
    referral_source: 'jsonb',
    referral_received_at: 'timestamptz',
  },
  conversations: {
    id: 'uuid',
    user_id: 'uuid',
    contact_id: 'uuid',
    status: 'text',
    assigned_agent_id: 'uuid',
    last_message_text: 'text',
    last_message_at: 'timestamptz',
    unread_count: 'int4',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    account_id: 'uuid',
    ai_autoreply_disabled: 'bool',
    ai_reply_count: 'int4',
    ai_handoff_summary: 'text',
    first_inbound_at: 'timestamptz',
    last_inbound_at: 'timestamptz',
    last_reply_at: 'timestamptz',
    closed_at: 'timestamptz',
  },
  custom_fields: {
    id: 'uuid',
    user_id: 'uuid',
    field_name: 'text',
    field_type: 'text',
    field_options: 'jsonb',
    created_at: 'timestamptz',
    account_id: 'uuid',
  },
  deals: {
    id: 'uuid',
    user_id: 'uuid',
    pipeline_id: 'uuid',
    stage_id: 'uuid',
    contact_id: 'uuid',
    conversation_id: 'uuid',
    title: 'text',
    value: 'numeric',
    currency: 'text',
    notes: 'text',
    expected_close_date: 'date',
    status: 'text',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    assigned_to: 'uuid',
    account_id: 'uuid',
    closed_at: 'timestamptz',
  },
  flow_nodes: {
    id: 'uuid',
    flow_id: 'uuid',
    node_key: 'text',
    node_type: 'text',
    config: 'jsonb',
    position_x: 'int4',
    position_y: 'int4',
    created_at: 'timestamptz',
  },
  flow_run_events: {
    id: 'uuid',
    flow_run_id: 'uuid',
    event_type: 'text',
    node_key: 'text',
    payload: 'jsonb',
    created_at: 'timestamptz',
  },
  flow_runs: {
    id: 'uuid',
    flow_id: 'uuid',
    user_id: 'uuid',
    contact_id: 'uuid',
    conversation_id: 'uuid',
    status: 'text',
    current_node_key: 'text',
    last_prompt_message_id: 'uuid',
    vars: 'jsonb',
    reprompt_count: 'int4',
    started_at: 'timestamptz',
    last_advanced_at: 'timestamptz',
    ended_at: 'timestamptz',
    end_reason: 'text',
    account_id: 'uuid',
    transition_seq: 'int4',
  },
  flows: {
    id: 'uuid',
    user_id: 'uuid',
    name: 'text',
    description: 'text',
    status: 'text',
    trigger_type: 'text',
    trigger_config: 'jsonb',
    entry_node_id: 'text',
    fallback_policy: 'jsonb',
    execution_count: 'int4',
    last_executed_at: 'timestamptz',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    account_id: 'uuid',
  },
  member_presence: {
    user_id: 'uuid',
    account_id: 'uuid',
    status: 'text',
    last_seen_at: 'timestamptz',
  },
  message_reactions: {
    id: 'uuid',
    message_id: 'uuid',
    conversation_id: 'uuid',
    actor_type: 'text',
    actor_id: 'uuid',
    emoji: 'text',
    created_at: 'timestamptz',
  },
  message_templates: {
    id: 'uuid',
    user_id: 'uuid',
    name: 'text',
    category: 'text',
    language: 'text',
    header_type: 'text',
    header_content: 'text',
    body_text: 'text',
    footer_text: 'text',
    buttons: 'jsonb',
    status: 'text',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    sample_values: 'jsonb',
    meta_template_id: 'text',
    rejection_reason: 'text',
    quality_score: 'text',
    header_handle: 'text',
    header_media_url: 'text',
    submission_error: 'text',
    last_submitted_at: 'timestamptz',
    account_id: 'uuid',
  },
  messages: {
    id: 'uuid',
    conversation_id: 'uuid',
    sender_type: 'text',
    sender_id: 'uuid',
    content_type: 'text',
    content_text: 'text',
    media_url: 'text',
    template_name: 'text',
    message_id: 'text',
    status: 'text',
    created_at: 'timestamptz',
    reply_to_message_id: 'uuid',
    interactive_reply_id: 'text',
    ai_generated: 'bool',
    interactive_payload: 'jsonb',
    media_type: 'text',
    error_code: 'int4',
    error_title: 'text',
    error_details: 'text',
  },
  notifications: {
    id: 'uuid',
    account_id: 'uuid',
    user_id: 'uuid',
    type: 'text',
    conversation_id: 'uuid',
    contact_id: 'uuid',
    actor_user_id: 'uuid',
    title: 'text',
    body: 'text',
    read_at: 'timestamptz',
    created_at: 'timestamptz',
  },
  pending_message_statuses: {
    id: 'uuid',
    account_id: 'uuid',
    wamid: 'text',
    status: 'text',
    error_code: 'int4',
    error_title: 'text',
    error_details: 'text',
    status_at: 'timestamptz',
    created_at: 'timestamptz',
  },
  pipeline_stages: {
    id: 'uuid',
    pipeline_id: 'uuid',
    name: 'text',
    position: 'int4',
    color: 'text',
    created_at: 'timestamptz',
  },
  pipelines: {
    id: 'uuid',
    user_id: 'uuid',
    name: 'text',
    created_at: 'timestamptz',
    account_id: 'uuid',
  },
  profiles: {
    id: 'uuid',
    user_id: 'uuid',
    full_name: 'text',
    email: 'text',
    avatar_url: 'text',
    role: 'text',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    beta_features: '_text',
    account_id: 'uuid',
    account_role: 'account_role_enum',
  },
  quick_replies: {
    id: 'uuid',
    account_id: 'uuid',
    user_id: 'uuid',
    title: 'text',
    kind: 'text',
    content_text: 'text',
    interactive_payload: 'jsonb',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
  },
  tags: {
    id: 'uuid',
    user_id: 'uuid',
    name: 'text',
    color: 'text',
    created_at: 'timestamptz',
    account_id: 'uuid',
  },
  webhook_endpoints: {
    id: 'uuid',
    account_id: 'uuid',
    created_by: 'uuid',
    url: 'text',
    secret: 'text',
    events: '_text',
    is_active: 'bool',
    last_delivery_at: 'timestamptz',
    failure_count: 'int4',
    created_at: 'timestamptz',
  },
  whatsapp_config: {
    id: 'uuid',
    user_id: 'uuid',
    phone_number_id: 'text',
    waba_id: 'text',
    access_token: 'text',
    verify_token: 'text',
    status: 'text',
    connected_at: 'timestamptz',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    registered_at: 'timestamptz',
    subscribed_apps_at: 'timestamptz',
    last_registration_error: 'text',
    account_id: 'uuid',
    mirror_inbound_media: 'bool',
    app_secret_binding: 'text',
  },
};

/** Tables completely inaccessible through browser-originated data API calls. */
export const SERVER_ONLY_TABLES = new Set<string>([
  'pending_message_statuses',
  'ai_knowledge_chunks',
  'automation_pending_executions',
]);

/**
 * Defense-in-depth column blocks for browser queries (mirrors migration 073 & 074
 * column-level GRANTs enforced inside PostgreSQL).
 */
export const BROWSER_BLOCKED_COLUMNS: Record<string, ReadonlySet<string>> = {
  whatsapp_config: new Set([
    'access_token',
    'verify_token',
    'app_secret_binding',
  ]),
  ai_configs: new Set(['api_key', 'embeddings_api_key']),
  webhook_endpoints: new Set(['secret']),
  api_keys: new Set(['key_hash']),
  account_invitations: new Set(['token_hash']),
};

/**
 * Known foreign-key relationships used for safe relational embeds in `.select(...)`.
 */
export const TABLE_RELATIONS: Record<string, RelationMeta[]> = {
  conversations: [
    {
      kind: 'many-to-one',
      target: 'contacts',
      localCol: 'contact_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'profiles',
      localCol: 'assigned_agent_id',
      remoteCol: 'user_id',
    },
    {
      kind: 'one-to-many',
      target: 'messages',
      localCol: 'id',
      remoteCol: 'conversation_id',
    },
  ],
  contacts: [
    {
      kind: 'one-to-many',
      target: 'contact_tags',
      localCol: 'id',
      remoteCol: 'contact_id',
    },
    {
      kind: 'one-to-many',
      target: 'contact_custom_values',
      localCol: 'id',
      remoteCol: 'contact_id',
    },
    {
      kind: 'one-to-many',
      target: 'conversations',
      localCol: 'id',
      remoteCol: 'contact_id',
    },
    {
      kind: 'one-to-many',
      target: 'deals',
      localCol: 'id',
      remoteCol: 'contact_id',
    },
  ],
  contact_tags: [
    {
      kind: 'many-to-one',
      target: 'tags',
      localCol: 'tag_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'contacts',
      localCol: 'contact_id',
      remoteCol: 'id',
    },
  ],
  messages: [
    {
      kind: 'many-to-one',
      target: 'conversations',
      localCol: 'conversation_id',
      remoteCol: 'id',
    },
  ],
  message_reactions: [
    {
      kind: 'many-to-one',
      target: 'messages',
      localCol: 'message_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'conversations',
      localCol: 'conversation_id',
      remoteCol: 'id',
    },
  ],
  broadcast_recipients: [
    {
      kind: 'many-to-one',
      target: 'contacts',
      localCol: 'contact_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'broadcasts',
      localCol: 'broadcast_id',
      remoteCol: 'id',
    },
  ],
  deals: [
    {
      kind: 'many-to-one',
      target: 'pipeline_stages',
      localCol: 'stage_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'pipelines',
      localCol: 'pipeline_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'contacts',
      localCol: 'contact_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'profiles',
      localCol: 'assigned_to',
      remoteCol: 'id',
      fkName: 'deals_assigned_to_fkey',
    },
  ],
  automation_logs: [
    {
      kind: 'many-to-one',
      target: 'automations',
      localCol: 'automation_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'contacts',
      localCol: 'contact_id',
      remoteCol: 'id',
    },
  ],
  flow_runs: [
    {
      kind: 'many-to-one',
      target: 'contacts',
      localCol: 'contact_id',
      remoteCol: 'id',
    },
    {
      kind: 'many-to-one',
      target: 'flows',
      localCol: 'flow_id',
      remoteCol: 'id',
    },
  ],
  profiles: [
    {
      kind: 'many-to-one',
      target: 'accounts',
      localCol: 'account_id',
      remoteCol: 'id',
    },
  ],
  pipeline_stages: [
    {
      kind: 'many-to-one',
      target: 'pipelines',
      localCol: 'pipeline_id',
      remoteCol: 'id',
    },
  ],
};

export const RPC_ALLOWLIST: Record<string, RpcMeta> = {
  dashboard_overview: {
    params: { p_days: 'integer', p_tz: 'text' },
    returns: 'json',
    browserAllowed: true,
  },
  filter_contacts_by_tags: {
    params: {
      p_tag_ids: 'uuid[]',
      p_search: 'text',
      p_limit: 'integer',
      p_offset: 'integer',
      p_phone_pattern: 'text',
    },
    returns: 'rows',
    browserAllowed: true,
  },
  touch_presence: {
    params: { p_status: 'text' },
    returns: 'void',
    browserAllowed: true,
  },
  set_member_role: {
    params: { p_user_id: 'uuid', p_new_role: 'account_role_enum' },
    returns: 'void',
    browserAllowed: false,
  },
  remove_account_member: {
    params: { p_user_id: 'uuid' },
    returns: 'scalar',
    browserAllowed: false,
  },
  transfer_account_ownership: {
    params: { p_new_owner_user_id: 'uuid' },
    returns: 'void',
    browserAllowed: false,
  },
  leave_account: {
    params: {},
    returns: 'scalar',
    browserAllowed: false,
  },
  peek_invitation: {
    params: { p_token_hash: 'text' },
    returns: 'json',
    browserAllowed: false,
  },
  redeem_invitation: {
    params: { p_token_hash: 'text' },
    returns: 'scalar',
    browserAllowed: false,
  },
  replace_flow_graph: {
    params: { p_flow_id: 'uuid', p_nodes: 'jsonb', p_flow: 'jsonb' },
    returns: 'scalar',
    browserAllowed: false,
  },
  replace_flow_nodes: {
    params: { p_flow_id: 'uuid', p_nodes: 'jsonb' },
    returns: 'scalar',
    browserAllowed: false,
  },
  list_timed_out_flow_runs: {
    params: { p_now: 'timestamptz', p_limit: 'integer' },
    returns: 'rows',
    browserAllowed: false,
  },
  increment_flow_execution_count: {
    params: { p_flow_id: 'uuid' },
    returns: 'void',
    browserAllowed: false,
  },
  increment_automation_execution_count: {
    params: { p_automation_id: 'uuid' },
    returns: 'void',
    browserAllowed: false,
  },
  claimable_automation_executions: {
    params: {
      p_now: 'timestamptz',
      p_total_limit: 'integer',
      p_per_account_limit: 'integer',
    },
    returns: 'rows',
    browserAllowed: false,
  },
  bump_conversation_on_inbound: {
    params: { p_conversation_id: 'uuid', p_last_message_text: 'text' },
    returns: 'void',
    browserAllowed: false,
  },
  create_broadcast_with_recipients: {
    params: {
      p_account_id: 'uuid',
      p_user_id: 'uuid',
      p_name: 'text',
      p_template_name: 'text',
      p_template_language: 'text',
      p_total_recipients: 'integer',
      p_contact_ids: 'uuid[]',
      p_template_params: 'jsonb',
    },
    returns: 'rows',
    browserAllowed: false,
  },
  acquire_broadcast_delivery_lease: {
    params: { p_broadcast_id: 'uuid' },
    returns: 'scalar',
    browserAllowed: false,
  },
  renew_broadcast_delivery_lease: {
    params: { p_broadcast_id: 'uuid', p_held: 'timestamptz' },
    returns: 'scalar',
    browserAllowed: false,
  },
  broadcast_delivery_in_flight: {
    params: { p_broadcast_id: 'uuid' },
    returns: 'scalar',
    browserAllowed: false,
  },
  claim_ai_reply_slot: {
    params: { conversation_id: 'uuid', max_replies: 'integer' },
    returns: 'scalar',
    browserAllowed: false,
  },
  match_ai_knowledge_fts: {
    params: { p_account_id: 'uuid', p_query: 'text', p_match_count: 'integer' },
    returns: 'rows',
    browserAllowed: false,
  },
  match_ai_knowledge_semantic: {
    params: {
      p_account_id: 'uuid',
      p_query_embedding: 'text',
      p_match_count: 'integer',
    },
    returns: 'rows',
    browserAllowed: false,
  },
  record_webhook_failure: {
    params: { endpoint_id: 'uuid', max_failures: 'integer' },
    returns: 'void',
    browserAllowed: false,
  },
};

export function assertValidTable(
  table: string,
  isBrowser: boolean
): Record<string, ColumnType> {
  const cols = TABLE_COLUMNS[table];
  if (!cols) {
    throw new Error(`Unknown table: ${table}`);
  }
  if (isBrowser && SERVER_ONLY_TABLES.has(table)) {
    throw new Error(`Table not accessible: ${table}`);
  }
  return cols;
}

export function assertValidColumn(
  table: string,
  column: string,
  isBrowser: boolean
): ColumnType {
  const cols = assertValidTable(table, isBrowser);
  const type = cols[column];
  if (!type) {
    throw new Error(`Unknown column ${table}.${column}`);
  }
  if (isBrowser && BROWSER_BLOCKED_COLUMNS[table]?.has(column)) {
    throw new Error(`Column not accessible: ${table}.${column}`);
  }
  return type;
}

export function visibleColumnsFor(table: string, isBrowser: boolean): string[] {
  const cols = assertValidTable(table, isBrowser);
  const blocked = isBrowser ? BROWSER_BLOCKED_COLUMNS[table] : undefined;
  return Object.keys(cols).filter((col) => !blocked?.has(col));
}

export function findRelation(
  fromTable: string,
  targetName: string,
  fkHint?: string
): RelationMeta {
  const rels = TABLE_RELATIONS[fromTable] ?? [];
  if (fkHint) {
    const byFk = rels.find(
      (r) => r.fkName === fkHint && r.target === targetName
    );
    if (byFk) return byFk;
  }
  const byTarget = rels.find((r) => r.target === targetName);
  if (!byTarget) {
    throw new Error(`No relation from ${fromTable} to ${targetName}`);
  }
  return byTarget;
}
