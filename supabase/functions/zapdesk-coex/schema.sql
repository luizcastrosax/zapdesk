begin;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists zd_bridge;
revoke all on schema zd_bridge from public, anon, authenticated;
create table if not exists zd_bridge.events(
 channel text not null, digest text not null, payload jsonb not null,
 created_at timestamptz default now(), primary key(channel,digest));
create table if not exists zd_bridge.archive(
 channel text not null, kind text not null, item text not null, peer text not null,
 ts bigint not null, data jsonb not null, primary key(channel,kind,item));
create index if not exists archive_time on zd_bridge.archive(channel,ts desc);
create table if not exists zd_bridge.kb(
 id serial primary key,channel text not null,title text not null,answer text not null,
 approved boolean not null default false,author integer not null,reviewer integer,created_at timestamptz default now());
create table if not exists zd_bridge.sync(
 channel text not null,kind text not null,actor integer not null,status text not null,
 started_at timestamptz default now(),primary key(channel,kind));
create table if not exists zd_bridge.binding(
 slot integer primary key check(slot in (1,2)),channel text unique not null,waba text not null,
 secret bytea not null,actor integer not null,created_at timestamptz default now());
alter table zd_bridge.binding drop constraint if exists binding_slot_check;
alter table zd_bridge.binding add constraint binding_slot_check check(slot in (1,2));
revoke all on all tables in schema zd_bridge from public,anon,authenticated;
commit;
