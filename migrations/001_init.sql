-- FollowUp Desk schema: agents, customers, requests (conversations), messages, follow-ups, knowledge base, settings.

CREATE TABLE agents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX agents_email_key ON agents (lower(email));

CREATE TABLE customers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  email      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customers_email_key ON customers (lower(email));

-- One request = one conversation with a customer about one need.
-- status: open (customer spoke last, we owe a reply) | waiting_on_customer (we spoke last; follow-ups may run)
--         escalated (a human must act; the AI stays out) | resolved
CREATE TABLE requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid NOT NULL REFERENCES customers (id),
  public_token      text NOT NULL UNIQUE,           -- chat link and reply+<token>@ email address
  subject           text NOT NULL,
  channel           text NOT NULL CHECK (channel IN ('email', 'chat')),
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting_on_customer', 'escalated', 'resolved')),
  ai_enabled        boolean NOT NULL DEFAULT true,
  ai_replies        integer NOT NULL DEFAULT 0,
  ai_claimed_at     timestamptz,                    -- set while the AI is answering, so two workers don't both reply
  followup_cycle    integer NOT NULL DEFAULT 0,     -- increments each time the customer writes (a new quiet spell)
  followups_sent    integer NOT NULL DEFAULT 0,     -- follow-ups sent in the current cycle
  escalation_reason text,
  email_thread_id   text,                           -- Message-ID that started the email thread
  last_customer_at  timestamptz,
  last_outbound_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at       timestamptz
);
CREATE INDEX requests_status_idx ON requests (status, updated_at DESC);
CREATE INDEX requests_followup_idx ON requests (last_outbound_at) WHERE status = 'waiting_on_customer';
CREATE INDEX requests_customer_idx ON requests (customer_id);

CREATE TABLE messages (
  id               bigserial PRIMARY KEY,
  request_id       uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  author           text NOT NULL CHECK (author IN ('customer', 'ai', 'agent', 'system')),
  kind             text NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'followup', 'note')),
  body             text NOT NULL,
  channel          text NOT NULL CHECK (channel IN ('email', 'chat', 'internal')),
  email_message_id text,
  meta             jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_request_idx ON messages (request_id, id);
-- The same inbound email delivered twice is stored once.
CREATE UNIQUE INDEX messages_email_message_id_key ON messages (email_message_id) WHERE email_message_id IS NOT NULL;

-- One row per follow-up attempt. The primary key makes "send follow-up #2 for this request" happen at most once,
-- even when several app containers run the scheduler at the same moment.
CREATE TABLE followups (
  request_id uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  cycle      integer NOT NULL,     -- which quiet spell (increments each time the customer writes)
  number     integer NOT NULL,
  status     text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (request_id, cycle, number)
);

CREATE TABLE knowledge (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title      text NOT NULL,
  content    text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  id                    integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  business_name         text NOT NULL DEFAULT 'Bright Basket',
  tone                  text NOT NULL DEFAULT 'warm, friendly and concise',
  ai_enabled            boolean NOT NULL DEFAULT true,
  followup_after_hours  numeric NOT NULL DEFAULT 24 CHECK (followup_after_hours > 0),
  max_followups         integer NOT NULL DEFAULT 2 CHECK (max_followups BETWEEN 0 AND 5),
  close_after_followups boolean NOT NULL DEFAULT true,
  max_ai_replies        integer NOT NULL DEFAULT 8 CHECK (max_ai_replies BETWEEN 1 AND 50),
  business_hours_start  integer NOT NULL DEFAULT 9 CHECK (business_hours_start BETWEEN 0 AND 23),
  business_hours_end    integer NOT NULL DEFAULT 18 CHECK (business_hours_end BETWEEN 1 AND 24),
  business_days         integer[] NOT NULL DEFAULT '{1,2,3,4,5,6}',   -- ISO weekdays, 1 = Monday
  timezone              text NOT NULL DEFAULT 'Africa/Lagos',
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings (id) VALUES (1);

-- A small example knowledge base for a made-up online grocery, so the AI has something to answer from on day one.
INSERT INTO knowledge (title, content) VALUES
  ('Delivery times', 'We deliver within Lagos in 1-2 working days and to other states in 3-5 working days. Orders placed before 12 noon on a working day are dispatched the same day. Customers get an SMS with a tracking link when the order leaves our warehouse.'),
  ('Delivery fees', 'Delivery is free on orders over ₦20,000. Below that, delivery costs ₦1,500 within Lagos and ₦3,500 to other states.'),
  ('Returns and damaged items', 'If an item arrives damaged or wrong, tell us within 48 hours with a photo and the order number. A team member reviews every case and arranges a replacement or refund. The assistant cannot approve refunds itself.'),
  ('Payment methods', 'We accept bank transfer, card payments and pay-on-delivery within Lagos. Pay-on-delivery is not available for orders over ₦100,000.'),
  ('Opening hours', 'Customer support is available Monday to Saturday, 9am to 6pm West Africa Time.'),
  ('Changing or cancelling an order', 'Orders can be changed or cancelled free of charge until they are dispatched. After dispatch, a team member must handle it.');
