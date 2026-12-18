import React, { useState, useEffect, useRef } from 'react';
import { useBus } from '../../context/BusContext';
import {
  Bus,
  Layout,
  Database,
  User,
  Shield,
  RotateCcw,
  LogOut,
  LogIn,
  Sliders,
  CheckCircle2,
  Ticket,
  ChevronDown,
  Settings,
  HelpCircle,
} from 'lucide-react';

export const Header: React.FC = () => {
  const {
    isAuthenticated,
    logout,
    setIsAuthenticated,
    appMode,
    setAppMode,
    liveRole,
    currentUser,
    currentDriver,
    currentAdmin,
    positions,
    departments,
    resetToDefault,
  } = useBus();

  const [profileOpen, setProfileOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // ปิด dropdown เมื่อคลิกนอก
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const currentPos =
    liveRole === 'admin'
      ? positions.find((p) => p.position_id === currentAdmin.position_id)
      : liveRole === 'driver'
      ? positions.find((p) => p.position_id === currentDriver.position_id)
      : null;

  const currentDept =
    liveRole === 'admin'
      ? departments.find((d) => d.department_id === currentAdmin.department_id)
      : liveRole === 'driver'
      ? departments.find((d) => d.department_id === currentDriver.department_id)
      : null;

  const roleMeta =
    liveRole === 'admin'
      ? {
          brand: 'MUT Admin Console',
          badge: 'ผู้ดูแลระบบ',
          badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
          iconColor: 'from-amber-500 to-orange-500',
          profileName: currentAdmin.fullname,
          profileSub: `${currentAdmin.username} · ${currentPos?.name || 'หัวหน้าฝ่าย'} · ${currentDept?.name || 'ฝ่ายบริหาร'}`,
          roleIcon: Shield,
        }
      : liveRole === 'driver'
      ? {
          brand: 'MUT Driver Portal',
          badge: 'พนักงานขับรถ',
          badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
          iconColor: 'from-amber-500 to-orange-500',
          profileName: currentDriver.fullname,
          profileSub: `${currentDriver.username} · ${currentPos?.name || 'พนักงานขับรถ'} · ${currentDept?.name || 'ฝ่ายบริการ'}`,
          roleIcon: Bus,
        }
      : {
          brand: 'MUT Bus Booking',
          badge: 'ผู้โดยสาร',
          badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
          iconColor: 'from-amber-500 to-orange-500',
          profileName: currentUser.name,
          profileSub: `${currentUser.username} · ${currentUser.user_type}`,
          roleIcon: User,
        };

  const RoleIcon = roleMeta.roleIcon;

  return (
    <header className="sticky top-0 z-50 bg-white/95 backdrop-blur-md border-b border-slate-200 shadow-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between h-16 gap-3">
          {/* ============ LEFT: Brand ============ */}
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl bg-gradient-to-tr ${
                !isAuthenticated ? 'from-amber-500 to-orange-500' : roleMeta.iconColor
              } flex items-center justify-center shadow-md text-white font-bold shrink-0`}
            >
              {!isAuthenticated ? <Bus className="w-5 h-5" /> : <RoleIcon className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-base sm:text-lg tracking-tight text-slate-900 truncate">
                  {!isAuthenticated ? 'MUT Bus Booking' : roleMeta.brand}
                </span>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                    !isAuthenticated ? 'bg-amber-50 text-amber-800 border-amber-200' : roleMeta.badgeColor
                  }`}
                >
                  {!isAuthenticated ? 'Miniproject' : roleMeta.badge}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 hidden sm:block truncate">
                {!isAuthenticated ? 'ระบบจองรถบัส ม.มหานคร' : 'ระบบขนส่งมหาวิทยาลัย'}
              </p>
            </div>
          </div>

          {/* ============ CENTER: Nav Tabs ============ */}
          <div className="hidden md:flex items-center gap-1">
            {/* Not logged in */}
            {!isAuthenticated && (
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
                <button
                  onClick={() => setAppMode('live')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-all ${
                    appMode === 'live'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>เข้าสู่ระบบ</span>
                </button>
                <button
                  onClick={() => setAppMode('figma')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-all ${
                    appMode === 'figma'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Layout className="w-3.5 h-3.5" />
                  <span>Figma</span>
                </button>
                <button
                  onClick={() => setAppMode('er')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-all ${
                    appMode === 'er'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>ER</span>
                </button>
              </div>
            )}

            {/* Admin */}
            {isAuthenticated && liveRole === 'admin' && (
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
                <button
                  onClick={() => setAppMode('live')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-all ${
                    appMode === 'live'
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>จัดการระบบ</span>
                </button>
                <button
                  onClick={() => setAppMode('er')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-all ${
                    appMode === 'er'
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>ฐานข้อมูล</span>
                </button>
              </div>
            )}

            {/* Driver */}
            {isAuthenticated && liveRole === 'driver' && (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                <span>โหมดพนักงานขับรถ</span>
              </div>
            )}

            {/* Passenger */}
            {isAuthenticated && liveRole === 'passenger' && (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 font-semibold">
                <Ticket className="w-3.5 h-3.5 text-amber-600" />
                <span>จองตั๋วเดินทาง</span>
              </div>
            )}
          </div>

          {/* ============ RIGHT: Profile / Login ============ */}
          <div className="flex items-center gap-2">
            {isAuthenticated ? (
              <div className="relative" ref={dropdownRef}>
                <button
                  onClick={() => setProfileOpen(!profileOpen)}
                  className="flex items-center gap-2 pl-2 pr-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 transition-colors"
                >
                  <div className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
                    <User className="w-3.5 h-3.5" />
                  </div>
                  <div className="hidden sm:block text-left max-w-[140px]">
                    <div className="text-xs font-bold text-slate-900 truncate">{roleMeta.profileName}</div>
                    <div className="text-[10px] text-slate-500 truncate">{currentUser?.username || currentAdmin?.username || currentDriver?.username}</div>
                  </div>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 transition-transform shrink-0 ${
                      profileOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {/* Dropdown */}
                {profileOpen && (
                  <div className="absolute right-0 mt-2 w-72 bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                    {/* Profile header */}
                    <div className="p-4 bg-slate-50 border-b border-slate-100">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-11 h-11 rounded-xl bg-gradient-to-tr ${roleMeta.iconColor} flex items-center justify-center text-white shrink-0 shadow-sm`}
                        >
                          <RoleIcon className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-bold text-slate-900 truncate">{roleMeta.profileName}</div>
                          <div className="text-[11px] text-slate-500 truncate">{roleMeta.profileSub}</div>
                        </div>
                      </div>
                    </div>

                    {/* Menu items */}
                    <div className="p-1.5">
                      <button
                        onClick={() => {
                          setProfileOpen(false);
                          if (window.confirm('ต้องการรีเซ็ตข้อมูลทั้งหมดกลับสู่ค่าเริ่มต้นหรือไม่?')) {
                            resetToDefault();
                          }
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors text-left"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                        <span>รีเซ็ตข้อมูลตัวอย่าง</span>
                      </button>

                      <button
                        onClick={() => {
                          setProfileOpen(false);
                          setAppMode('er');
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors text-left"
                      >
                        <Database className="w-3.5 h-3.5 text-slate-500" />
                        <span>ดูโครงสร้างฐานข้อมูล</span>
                      </button>

                      <button
                        onClick={() => {
                          setProfileOpen(false);
                          setAppMode('figma');
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors text-left"
                      >
                        <Layout className="w-3.5 h-3.5 text-slate-500" />
                        <span>ดู Figma Canvas</span>
                      </button>
                    </div>

                    <div className="p-1.5 border-t border-slate-100">
                      <button
                        onClick={() => {
                          setProfileOpen(false);
                          logout();
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-bold text-rose-700 hover:bg-rose-50 transition-colors text-left"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>ออกจากระบบ</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <button
                onClick={() => {
                  setAppMode('live');
                  setIsAuthenticated(false);
                }}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs shadow-sm transition-colors"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>เข้าสู่ระบบ</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};