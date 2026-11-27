CREATE TABLE public.entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('income','expense')),
  category text NOT NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  note text,
  raw_transcript text,
  created_at timestamptz NOT NULL DEFAULT now(),
  entry_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date)
);
CREATE INDEX entries_device_date_idx ON public.entries (device_id, entry_date);
GRANT ALL ON public.entries TO service_role;
ALTER TABLE public.entries ENABLE ROW LEVEL SECURITY;