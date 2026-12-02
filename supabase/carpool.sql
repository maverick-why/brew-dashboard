-- DB 拼车日历 · Supabase 数据库脚本（含自动加入）
-- 在 Supabase 后台 SQL Editor 里整段运行一次即可，可重复运行。
-- 两张表对外完全关闭；只通过下面的函数读写。
-- 修改凭证 token 只在发布／加入时返回给本人一次，列表永远不返回它。

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.carpool_trips (
  id          uuid primary key default gen_random_uuid(),
  dir         text not null check (dir in ('go','bk')),          -- go=去深圳 bk=回香港
  port        text not null check (port in ('深圳湾','罗湖','福田')),
  d           date not null,
  t1          text not null check (t1 ~ '^\d{2}:\d{2}$'),
  t2          text check (t2 is null or t2 ~ '^\d{2}:\d{2}$'),
  want        int  not null check (want between 1 and 4),          -- 想再找几人
  fare        int  check (fare is null or fare between 1 and 999),
  car         text not null default '待约车' check (car in ('待约车','已约车')),
  plate       text check (plate is null or plate ~ '^[0-9A-Za-z]{1,2}$'),
  who         text not null check (char_length(who) between 1 and 20),
  note        text check (note is null or char_length(note) <= 60),
  st          text not null default '找人中' check (st in ('找人中','已满','已取消')),
  token       text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.carpool_joins (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.carpool_trips(id) on delete cascade,
  who         text not null check (char_length(who) between 1 and 20),
  n           int  not null check (n between 1 and 4),
  token       text not null,
  created_at  timestamptz not null default now()
);
create index if not exists carpool_joins_trip on public.carpool_joins(trip_id);

alter table public.carpool_trips enable row level security;
alter table public.carpool_joins enable row level security;
revoke all on public.carpool_trips from anon, authenticated;
revoke all on public.carpool_joins from anon, authenticated;

-- 读：昨天到未来60天，附带加入名单；不含任何 token
create or replace function public.carpool_list()
returns json
language sql security definer set search_path = public stable as $$
  select coalesce(json_agg(t order by t.d, t.t1), '[]'::json) from (
    select c.id, c.dir, c.port, c.d, c.t1, c.t2, c.want, c.fare, c.car, c.plate,
           c.who, c.note, c.st, c.updated_at,
           coalesce((select json_agg(json_build_object('id', j.id, 'who', j.who, 'n', j.n) order by j.created_at)
                     from carpool_joins j where j.trip_id = c.id), '[]'::json) as joins
    from carpool_trips c
    where c.d >= (now() at time zone 'Asia/Hong_Kong')::date - 1
      and c.d <= (now() at time zone 'Asia/Hong_Kong')::date + 60
  ) t;
$$;

-- 发起
create or replace function public.carpool_create(
  p_dir text, p_port text, p_d date, p_t1 text, p_t2 text,
  p_want int, p_fare int, p_who text, p_note text)
returns json
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_today date := (now() at time zone 'Asia/Hong_Kong')::date;
  v_token text := encode(gen_random_bytes(16), 'hex');
  v_id uuid := gen_random_uuid();
begin
  if p_d < v_today or p_d > v_today + 30 then raise exception '日期需在今天到30天内'; end if;
  if p_want not between 1 and 3 then raise exception '还差人数需为1到3人'; end if;
  if (select count(*) from carpool_trips where created_at > now() - interval '1 minute') >= 10 then
    raise exception '发布太频繁，请稍后再试';
  end if;
  insert into carpool_trips (id, dir, port, d, t1, t2, want, fare, who, note, token)
  values (v_id, p_dir, p_port, p_d, p_t1, nullif(p_t2,''), p_want, p_fare,
          btrim(p_who), nullif(btrim(coalesce(p_note,'')),''), v_token);
  return json_build_object('id', v_id, 'token', v_token);
end $$;

-- 加入：锁行防止超员
create or replace function public.carpool_join(p_trip uuid, p_who text, p_n int)
returns json
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_st text;
  v_d date;
  v_want int;
  v_taken int;
  v_token text := encode(gen_random_bytes(16), 'hex');
  v_id uuid := gen_random_uuid();
begin
  perform 1 from carpool_trips where id = p_trip for update;
  if not found then raise exception '这个拼车不存在'; end if;
  v_st := (select st from carpool_trips where id = p_trip);
  v_d := (select d from carpool_trips where id = p_trip);
  v_want := (select want from carpool_trips where id = p_trip);
  if v_st <> '找人中' then raise exception '这个拼车已满或已取消'; end if;
  if v_d < (now() at time zone 'Asia/Hong_Kong')::date then raise exception '这个拼车已过期'; end if;
  if (select count(*) from carpool_joins where created_at > now() - interval '1 minute') >= 20 then
    raise exception '操作太频繁，请稍后再试';
  end if;
  v_taken := (select coalesce(sum(n),0) from carpool_joins where trip_id = p_trip);
  if p_n < 1 or v_taken + p_n > v_want then
    raise exception '名额不够了，还差 % 人', greatest(v_want - v_taken, 0);
  end if;
  insert into carpool_joins (id, trip_id, who, n, token)
  values (v_id, p_trip, btrim(p_who), p_n, v_token);
  return json_build_object('id', v_id, 'token', v_token);
end $$;

-- 退出（加入者本人）
create or replace function public.carpool_leave(p_join uuid, p_token text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  delete from carpool_joins where id = p_join and token = p_token;
  return found;
end $$;

-- 发起人修改
create or replace function public.carpool_update(
  p_id uuid, p_token text, p_want int, p_st text, p_car text,
  p_plate text, p_fare int, p_note text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_taken int;
begin
  v_taken := (select coalesce(sum(n),0) from carpool_joins where trip_id = p_id);
  if p_want < greatest(v_taken,1) then raise exception '已有 % 人加入，人数不能少于这个数', v_taken; end if;
  update carpool_trips set
    want = p_want, st = p_st, car = p_car,
    plate = nullif(btrim(coalesce(p_plate,'')),''),
    fare = p_fare,
    note = nullif(btrim(coalesce(p_note,'')),''),
    updated_at = now()
  where id = p_id and token = p_token;
  return found;
end $$;

-- 发起人移除某个加入者
create or replace function public.carpool_kick(p_id uuid, p_token text, p_join uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from carpool_trips where id = p_id and token = p_token) then return false; end if;
  delete from carpool_joins where id = p_join and trip_id = p_id;
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'carpool_list()',
    'carpool_create(text,text,date,text,text,int,int,text,text)',
    'carpool_join(uuid,text,int)',
    'carpool_leave(uuid,text)',
    'carpool_update(uuid,text,int,text,text,text,int,text)',
    'carpool_kick(uuid,text,uuid)'
  ] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon', f);
  end loop;
end $$;
