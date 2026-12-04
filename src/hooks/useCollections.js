// Real-time Firestore collection hooks for AJKO
import { useEffect, useMemo, useState } from 'react';
import {
  collection, onSnapshot, query, where, orderBy, getDocs,
} from 'firebase/firestore';
import { db } from '../firebase';
import { getUrgency } from '../utils/format';

// Milliseconds from a Firestore Timestamp / Date / number (null-safe).
function ms(t) {
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (t.seconds) return t.seconds * 1000;
  if (t instanceof Date) return t.getTime();
  return typeof t === 'number' ? t : 0;
}

// sortFn is applied client-side so we can avoid composite (where + orderBy)
// indexes, which otherwise make the listener error out and return nothing.
function useLiveQuery(buildQuery, deps, sortFn) {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const q = buildQuery();
    if (!q) { setData([]); setLoading(false); return undefined; }
    const unsub = onSnapshot(q, (snap) => {
      let rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (sortFn) rows = rows.sort(sortFn);
      setData(rows);
      setLoading(false);
    }, (err) => {
      // eslint-disable-next-line no-console
      console.error('Firestore listener error', err);
      setLoading(false);
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, loading };
}

// Orders, role-scoped. Vendor → their one channel. Team → only the channels
// they've been added to. Admin → everything.
export function useOrders(profile) {
  const res = useLiveQuery(() => {
    if (!profile) return null;
    const base = collection(db, 'orders');
    if (profile.role === 'vendor') {
      if (!profile.channelId) return null;
      return query(base, where('channelId', '==', profile.channelId));
    }
    if (profile.role === 'team') {
      const chs = profile.assignedChannels || [];
      if (!chs.length) return null;
      return query(base, where('channelId', 'in', chs.slice(0, 30)));
    }
    return query(base, orderBy('createdAt', 'desc')); // admin
  }, [profile?.id, profile?.role, profile?.channelId, (profile?.assignedChannels || []).join(',')], (a, b) => ms(b.createdAt) - ms(a.createdAt));
  // Soft-deleted orders disappear from EVERY order view (Orders, Home, Search,
  // and the tracker's AJKO sync). The record is kept in Firestore (recoverable).
  const data = useMemo(() => res.data.filter((o) => !o.deleted), [res.data]);
  return { ...res, data };
}

export function useUsers() {
  return useLiveQuery(
    () => collection(db, 'users'),
    [],
    (a, b) => ms(b.createdAt) - ms(a.createdAt)
  );
}

// One-time (non-live) users fetch — for places that only need names (e.g. the
// dashboard's "Created by"), so we don't keep a live listener on the whole
// users collection. Names change rarely; this loads once per mount.
export function useUsersOnce() {
  const [data, setData] = useState([]);
  useEffect(() => {
    let alive = true;
    getDocs(collection(db, 'users'))
      .then((snap) => { if (alive) setData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return { data };
}

// Channels, role-scoped. Admin sees all; everyone else sees channels they belong to.
export function useChannels(profile) {
  return useLiveQuery(() => {
    if (!profile) return null;
    const base = collection(db, 'channels');
    if (profile.role === 'admin') return base;
    return query(base, where('memberIds', 'array-contains', profile.id));
  }, [profile?.id, profile?.role]);
}

// Channels for the ORDER-CREATE picker. Admin + team see EVERY channel, so any
// channel just added in Members is immediately selectable (the membership-scoped
// useChannels hid brand-new channels, which have empty memberIds, from team).
// Vendors stay membership-scoped (they don't create orders) so their reads never
// hit a channel the rules forbid.
export function useOrderCreateChannels(profile) {
  return useLiveQuery(() => {
    if (!profile) return null;
    const base = collection(db, 'channels');
    if (profile.role === 'vendor') return query(base, where('memberIds', 'array-contains', profile.id));
    return base;
  }, [profile?.id, profile?.role]);
}

export function useChannelMessages(channelId) {
  return useLiveQuery(
    () => (channelId ? query(collection(db, 'messages'), where('channelId', '==', channelId)) : null),
    [channelId],
    (a, b) => ms(a.timestamp) - ms(b.timestamp) // oldest → newest
  );
}

export function useOrderMessages(orderId) {
  return useLiveQuery(
    () => (orderId ? query(collection(db, 'messages'), where('orderId', '==', orderId)) : null),
    [orderId],
    (a, b) => ms(a.timestamp) - ms(b.timestamp)
  );
}

export function useNotifications(userId) {
  return useLiveQuery(
    () => (userId ? query(collection(db, 'notifications'), where('userId', '==', userId)) : null),
    [userId],
    (a, b) => ms(b.timestamp) - ms(a.timestamp) // newest first
  );
}

// AI call records (admin only). Gated by `enabled` so non-admins never subscribe.
// Empty until the calling engine (Sarvam) is wired post-KYC.
export function useCalls(enabled) {
  return useLiveQuery(
    () => (enabled ? collection(db, 'calls') : null),
    [enabled],
    (a, b) => ms(b.at) - ms(a.at) // newest first
  );
}

// "Do Calls" records (admin only) — staff→karigar masked calls placed from the
// app. A NEW, SEPARATE collection from `calls` (the AI reminder calls); the two
// never mix. Gated by `enabled` so non-admins never subscribe. Empty until the
// telephony provider (Exotel) is wired and real calls start writing here.
export function useDoCalls(enabled) {
  return useLiveQuery(
    () => (enabled ? collection(db, 'doCalls') : null),
    [enabled],
    (a, b) => ms(b.at) - ms(a.at) // newest first
  );
}

// Deletion-approval requests (tracker). Admin + team read; team create; admin
// approves/rejects. Gated by `enabled` so vendors never subscribe.
export function useDeleteRequests(enabled) {
  return useLiveQuery(
    () => (enabled ? collection(db, 'deleteRequests') : null),
    [enabled],
    (a, b) => ms(b.requestedAt) - ms(a.requestedAt), // newest first
  );
}

// Order Follow-up records (admin + team only). A NEW, SEPARATE collection
// (`orderFollowups`) — never mixed with `orders`, which it only reads. Gated by
// `enabled` so vendors never subscribe.
export function useFollowups(enabled) {
  return useLiveQuery(
    () => (enabled ? collection(db, 'orderFollowups') : null),
    [enabled],
    (a, b) => ms(b.updatedAt) - ms(a.updatedAt) // most recently touched first
  );
}

// Derived helpers
export function decorateOrders(orders) {
  return orders.map((o) => {
    const urg = getUrgency(o.dueDate, o.stage);
    return { ...o, urgency: urg, isOverdue: urg.overdue };
  });
}
