import {
  IcHome, IcOrders, IcMembers, IcSettings, IcProfile, IcPhoneOutgoing, IcFollowup, IcCheck,
} from './Icons';

const NAVS = {
  admin: [
    { to: '/', label: 'Home', icon: IcHome },
    { to: '/do-calls', label: 'Do Calls', icon: IcPhoneOutgoing },
    { to: '/orders', label: 'Orders', icon: IcOrders },
    { to: '/followups', label: 'Tracker', icon: IcFollowup },
    { to: '/approvals', label: 'Approvals', icon: IcCheck },
    { to: '/members', label: 'Members', icon: IcMembers },
    { to: '/settings', label: 'Settings', icon: IcSettings },
  ],
  team: [
    { to: '/', label: 'Home', icon: IcHome },
    { to: '/do-calls', label: 'Do Calls', icon: IcPhoneOutgoing },
    { to: '/orders', label: 'Orders', icon: IcOrders },
    { to: '/followups', label: 'Tracker', icon: IcFollowup },
    { to: '/profile', label: 'Profile', icon: IcProfile },
  ],
  vendor: [
    { to: '/', label: 'Home', icon: IcHome },
    { to: '/orders', label: 'Orders', icon: IcOrders },
    { to: '/profile', label: 'Profile', icon: IcProfile },
  ],
};

export function getNavItems(role) {
  return NAVS[role] || NAVS.team;
}

export function isActivePath(pathname, to) {
  return to === '/' ? pathname === '/' : pathname.startsWith(to);
}
