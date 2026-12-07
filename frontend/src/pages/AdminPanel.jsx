import React, { useState, useEffect, useCallback } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import CompanyMap from '../components/CompanyMap'
import { getSession, clearSession } from '../lib/session'
import LanguageSwitcher from '../components/LanguageSwitcher'
import MetricsDashboard from '../components/MetricsDashboard'
import LiveTestPaymentCard from '../components/LiveTestPaymentCard'
import AdminTwoFactor from '../components/AdminTwoFactor'
import AdminFinance from '../components/AdminFinance'
import AdminPacNetwork, { AdminPacAgent } from '../components/AdminPacNetwork'

export default function AdminPanel() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // Coming back from a Stripe live test payment → open the tab that shows its result
  const [tab, setTab] = useState(() => (new URLSearchParams(window.location.search).get('payment') ? 'metrics' : 'overview'))
  const [stats, setStats] = useState(null)
  const [users, setUsers] = useState([])
  const [companies, setCompanies] = useState([])
  const [missions, setMissions] = useState([])
  const [pagination, setPagination] = useState({})
  // Audit log state
  const [auditLog, setAuditLog] = useState([])
  const [auditQ, setAuditQ] = useState('')
  const [q, setQ] = useState('')
  const [saving, setSaving]                 = useState({})
  const [levelInputs, setLevelInputs]       = useState({})
  const [missionStatus, setMissionStatus]   = useState({})
  const [statusSaving, setStatusSaving]     = useState({})
  const [expandedReport, setExpandedReport] = useState(null)
  const [suspendModal, setSuspendModal]     = useState(null)
  const [suspendReason, setSuspendReason]   = useState('')
  const [suspending, setSuspending]         = useState({})
  const [levelErrors, setLevelErrors]       = useState({})
  const [domainModal, setDomainModal]       = useState(null)   // { companyId, companyName }
  const [domainReason, setDomainReason]     = useState('')
  const [domainError, setDomainError]       = useState('')
  const [domainSaving, setDomainSaving]     = useState(false)
  const [expandedDocs, setExpandedDocs]     = useState(null)   // companyId
  const [companyDocs, setCompanyDocs]       = useState({})     // { [companyId]: docs[] }
  const [docReviewing, setDocReviewing]     = useState({})
  // PAC state
  const [pacSubTab, setPacSubTab]           = useState('agents')
  const [pacAgentView, setPacAgentView]     = useState(null)   // pac_profiles.id shown in the 360° view
  const [pacAgents, setPacAgents]           = useState([])
  const [pacAgentFilter, setPacAgentFilter] = useState({ tier: '', kyc_status: '' })
  const [pacSupervision, setPacSupervision] = useState([])
  const [pacBonus, setPacBonus]             = useState([])
  const [kycModal, setKycModal]             = useState(null)   // { pacId, name, tier }
  const [kycForm, setKycForm]               = useState({ kyc_status: 'approved', pac_tier: '', notes: '' })
  const [kycSaving, setKycSaving]           = useState(false)
  const [supActioning, setSupActioning]     = useState({})
  const [bonusActioning, setBonusActioning] = useState({})
  const [missionScoreModal, setMissionScoreModal] = useState(null)
  const [missionScoreForm, setMissionScoreForm]   = useState({ admin_score: '', payment_confirmed: false, stripe_invoice_id: '' })
  const [missionScoreSaving, setMissionScoreSaving] = useState(false)
  const [upgradeApproving, setUpgradeApproving]   = useState({}) // { [pacId]: bool }
  // Mission create modal
  const [createMissionModal, setCreateMissionModal] = useState(false)
  const [createMissionForm, setCreateMissionForm]   = useState({ title: '', description: '', company_name: '', location: '', type: '', fee_usd: '', level: '2', pac_tier_required: 'S2', due_date: '' })
  const [createMissionSaving, setCreateMissionSaving] = useState(false)
  // Per-mission assign / cancel / client-score
  const [assignModal, setAssignModal]               = useState(null) // { missionId }
  const [assignAgentId, setAssignAgentId]           = useState('')
  const [assignSaving, setAssignSaving]             = useState({})
  const [cancelSaving, setCancelSaving]             = useState({})
  const [clientScoreModal, setClientScoreModal]     = useState(null) // { missionId, pacName }
  const [clientScoreVal, setClientScoreVal]         = useState(0)
  const [clientScoreSaving, setClientScoreSaving]   = useState(false)
  // Mission filter bar
  const [missionFilter, setMissionFilter] = useState({ status: '', q: '', unassigned: false, tier_required: '' })
  // Disputes state
  const [disputes, setDisputes]           = useState([])
  const [disputeFilter, setDisputeFilter] = useState('open')   // open | under_review | resolved | ''
  const [disputePag, setDisputePag]       = useState({})
  const [resolveModal, setResolveModal]   = useState(null)     // { id, mission_title, company_name }
  const [resolveForm, setResolveForm]     = useState({ resolution: 'upheld', resolution_note: '' })
  const [resolveSaving, setResolveSaving] = useState(false)
  // Fraud alerts state
  const [fraudAlerts, setFraudAlerts]       = useState([])
  const [fraudPag, setFraudPag]             = useState({})
  const [fraudFilter, setFraudFilter]       = useState('open')  // 'open' | 'resolved'
  const [fraudResolving, setFraudResolving] = useState({})
  const [exportingCSV, setExportingCSV]     = useState(false)

  useEffect(() => {
    const user = getSession()
    if (!user || user.role !== 'admin') { navigate('/login'); return }
    fetchStats()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab === 'users')     fetchUsers(1)
    if (tab === 'companies') fetchCompanies(1)
    if (tab === 'missions')  fetchMissions(1)
    if (tab === 'audit')     fetchAuditLog(1)
    if (tab === 'pac')       fetchPacAgents()
    if (tab === 'disputes')  fetchDisputes(1, disputeFilter)
    if (tab === 'fraud')     fetchFraudAlerts(1, fraudFilter)
  }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab === 'pac' && pacSubTab === 'agents')     fetchPacAgents()
    if (tab === 'pac' && pacSubTab === 'supervision') fetchPacSupervision()
    if (tab === 'pac' && pacSubTab === 'bonus')       fetchPacBonus()
  }, [pacSubTab]) // eslint-disable-line react-hooks/exhaustive-deps

  const fetchStats = async () => {
    try {
      const res = await api.get('/api/admin/stats')
      setStats(res.data)
    } catch { /* silent */ }
  }

  const fetchUsers = useCallback(async (page = 1) => {
    try {
      const res = await api.get(`/api/admin/users?page=${page}&limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      setUsers(res.data.data)
      setPagination(p => ({ ...p, users: res.data.pagination }))
    } catch { /* silent */ }
  }, [q])

  const fetchCompanies = useCallback(async (page = 1) => {
    try {
      const res = await api.get(`/api/admin/companies?page=${page}&limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      setCompanies(res.data.data)
      setPagination(p => ({ ...p, companies: res.data.pagination }))
    } catch { /* silent */ }
  }, [q])

  const fetchMissions = useCallback(async (page = 1, filters) => {
    try {
      const f   = filters || missionFilter
      const qs  = new URLSearchParams({ page, limit: 50 })
      if (f.status)       qs.set('status',       f.status)
      if (f.q)            qs.set('q',            f.q)
      if (f.unassigned)   qs.set('unassigned',   '1')
      if (f.tier_required) qs.set('tier_required', f.tier_required)
      const res = await api.get(`/api/admin/missions?${qs}`)
      setMissions(res.data.data)
      setPagination(p => ({ ...p, missions: res.data.pagination }))
    } catch { /* silent */ }
  }, [missionFilter])

  const fetchAuditLog = useCallback(async (page = 1, q = '') => {
    try {
      const qs = new URLSearchParams({ page, limit: 50 })
      if (q) qs.set('q', q)
      const res = await api.get(`/api/admin/audit-log?${qs}`)
      setAuditLog(res.data.data || [])
      setPagination(p => ({ ...p, audit: res.data.pagination }))
    } catch { /* silent */ }
  }, [])

  const fetchDisputes = useCallback(async (page = 1, status = '') => {
    try {
      const qs = new URLSearchParams({ page, limit: 50 })
      if (status) qs.set('status', status)
      const res = await api.get(`/api/admin/disputes?${qs}`)
      setDisputes(res.data.data || [])
      setDisputePag(res.data.pagination || {})
    } catch { /* silent */ }
  }, [])

  const resolveDispute = async () => {
    if (!resolveModal) return
    setResolveSaving(true)
    try {
      await api.patch(`/api/admin/disputes/${resolveModal.id}/resolve`, resolveForm)
      setResolveModal(null)
      setResolveForm({ resolution: 'upheld', resolution_note: '' })
      fetchDisputes(1, disputeFilter)
    } catch { /* silent */ }
    finally { setResolveSaving(false) }
  }

  // ── Fraud alerts ───────────────────────────────────────────────────────────
  const fetchFraudAlerts = useCallback(async (page = 1, filter = 'open') => {
    try {
      const resolved = filter === 'resolved'
      const res = await api.get(`/api/admin/fraud-alerts?page=${page}&limit=50&resolved=${resolved}`)
      setFraudAlerts(res.data.data || [])
      setFraudPag(res.data.pagination || {})
    } catch { /* silent */ }
  }, [])

  const resolveFraudAlert = async (alertId) => {
    setFraudResolving(s => ({ ...s, [alertId]: true }))
    try {
      await api.patch(`/api/admin/fraud-alerts/${alertId}/resolve`, {})
      setFraudAlerts(prev => prev.filter(a => a.id !== alertId))
    } catch { /* silent */ }
    finally { setFraudResolving(s => ({ ...s, [alertId]: false })) }
  }

  // ── CSV export ─────────────────────────────────────────────────────────────
  const exportCompaniesCSV = async () => {
    setExportingCSV(true)
    try {
      const res = await api.get('/api/admin/export/companies', { responseType: 'blob' })
      const url  = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8;' }))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', `mydd-companies-${new Date().toISOString().slice(0, 10)}.csv`)
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch { /* silent */ }
    finally { setExportingCSV(false) }
  }

  const setCompanyLevel = async (companyId, level) => {
    setSaving(s => ({ ...s, [companyId]: true }))
    try {
      await api.patch(`/api/admin/companies/${companyId}/level`, { level: parseInt(level, 10) })
      setCompanies(prev => prev.map(c => c.id === companyId ? { ...c, certification_level: parseInt(level, 10) } : c))
      setLevelErrors(e => ({ ...e, [companyId]: '' }))
      fetchStats()
    } catch (err) {
      // e.g. 409 — level 2+ refused by the professional-domain rule
      setLevelErrors(e => ({ ...e, [companyId]: err.response?.data?.error || t('admin.companies.level_error') }))
    }
    finally { setSaving(s => ({ ...s, [companyId]: false })) }
  }

  const updateMissionStatus = async (missionId, status) => {
    setStatusSaving(s => ({ ...s, [missionId]: true }))
    try {
      await api.patch(`/api/admin/missions/${missionId}/status`, { status })
      setMissions(prev => prev.map(m => m.id === missionId ? { ...m, status } : m))
    } catch { /* silent */ }
    finally { setStatusSaving(s => ({ ...s, [missionId]: false })) }
  }

  const toggleSuspend = async (companyId, isSuspended, reason = '') => {
    setSuspending(s => ({ ...s, [companyId]: true }))
    try {
      await api.patch(`/api/admin/companies/${companyId}/suspend`, { suspend: !isSuspended, reason })
      setCompanies(prev => prev.map(c => c.id === companyId
        ? { ...c, suspended_at: !isSuspended ? new Date().toISOString() : null, suspended_reason: reason }
        : c
      ))
      setSuspendModal(null)
      setSuspendReason('')
    } catch { /* silent */ }
    finally { setSuspending(s => ({ ...s, [companyId]: false })) }
  }

  // Professional-domain exception (reason required, audited server-side; needs admin 2FA)
  const saveDomainOverride = async (companyId, reason) => {
    setDomainSaving(true); setDomainError('')
    try {
      const res = await api.patch(`/api/admin/companies/${companyId}/domain-override`, { reason: reason || null })
      const value = res.data?.company?.domain_override_reason ?? null
      setCompanies(prev => prev.map(c => c.id === companyId ? { ...c, domain_override_reason: value } : c))
      setDomainModal(null); setDomainReason('')
    } catch (err) {
      setDomainError(err.response?.data?.error || t('admin.companies.domain_override_error'))
    } finally { setDomainSaving(false) }
  }

  const loadCompanyDocs = async (companyId) => {
    if (companyDocs[companyId]) { setExpandedDocs(expandedDocs === companyId ? null : companyId); return }
    try {
      const res = await api.get(`/api/documents/admin/${companyId}`)
      setCompanyDocs(d => ({ ...d, [companyId]: res.data.documents || [] }))
      setExpandedDocs(companyId)
    } catch { /* silent */ }
  }

  const reviewDoc = async (docId, companyId, status) => {
    setDocReviewing(r => ({ ...r, [docId]: true }))
    try {
      await api.patch(`/api/documents/admin/${docId}/review`, { status })
      setCompanyDocs(d => ({
        ...d,
        [companyId]: (d[companyId] || []).map(doc => doc.id === docId ? { ...doc, status } : doc),
      }))
    } catch { /* silent */ }
    finally { setDocReviewing(r => ({ ...r, [docId]: false })) }
  }

  const handleSearch = (e) => {
    e.preventDefault()
    if (tab === 'users')     fetchUsers(1)
    if (tab === 'companies') fetchCompanies(1)
  }

  const handleLogout = async () => {
    try { await api.post('/api/auth/logout') } catch { /* best-effort */ }
    clearSession()
    navigate('/login')
  }

  // ── PAC helpers ──────────────────────────────────────────────────────────────
  const fetchPacAgents = async () => {
    try {
      const qs = new URLSearchParams()
      if (pacAgentFilter.tier)       qs.set('tier', pacAgentFilter.tier)
      if (pacAgentFilter.kyc_status) qs.set('kyc_status', pacAgentFilter.kyc_status)
      if (pacAgentFilter.eligible)   qs.set('eligible', pacAgentFilter.eligible)
      qs.set('limit', '100')
      const res = await api.get(`/api/admin/pac/agents?${qs}`)
      setPacAgents(res.data.agents || res.data.data || [])
    } catch { /* silent */ }
  }

  const fetchPacSupervision = async () => {
    try {
      const res = await api.get('/api/pac/admin/supervision/pending')
      setPacSupervision(res.data.requests || [])
    } catch { /* silent */ }
  }

  const fetchPacBonus = async () => {
    try {
      const res = await api.get('/api/pac/admin/bonus/statements')
      setPacBonus(res.data.statements || [])
    } catch { /* silent */ }
  }

  // ── Mission CRUD handlers ──────────────────────────────────────────────────
  const createMission = async () => {
    setCreateMissionSaving(true)
    try {
      const res = await api.post('/api/admin/missions', {
        ...createMissionForm,
        level: parseInt(createMissionForm.level, 10) || null,
        // empty = the grid fee of the level (backend lib/missionFees.js)
        fee_usd: parseInt(createMissionForm.fee_usd, 10) >= 0 ? parseInt(createMissionForm.fee_usd, 10) : null,
      })
      setMissions(prev => [res.data.mission, ...prev])
      setCreateMissionModal(false)
      setCreateMissionForm({ title: '', description: '', company_name: '', location: '', type: '', fee_usd: '', level: '2', pac_tier_required: 'S2', due_date: '' })
    } catch (e) {
      alert(e.response?.data?.error || t('admin.ui.err_create'))
    } finally {
      setCreateMissionSaving(false)
    }
  }

  const assignMission = async (missionId) => {
    if (!assignAgentId) return
    setAssignSaving(prev => ({ ...prev, [missionId]: true }))
    try {
      const res = await api.patch(`/api/admin/missions/${missionId}/assign`, { pac_user_id: parseInt(assignAgentId, 10) })
      setMissions(prev => prev.map(m => m.id === missionId ? { ...m, ...res.data.mission, pac_name: res.data.agent?.name } : m))
      setAssignModal(null)
      setAssignAgentId('')
    } catch (e) {
      alert(e.response?.data?.error || t('admin.ui.err_assign'))
    } finally {
      setAssignSaving(prev => ({ ...prev, [missionId]: false }))
    }
  }

  const cancelMission = async (missionId) => {
    if (!window.confirm(t('admin.ui.confirm_cancel_mission'))) return
    setCancelSaving(prev => ({ ...prev, [missionId]: true }))
    try {
      await api.patch(`/api/admin/missions/${missionId}/cancel`)
      setMissions(prev => prev.map(m => m.id === missionId ? { ...m, status: 'cancelled' } : m))
    } catch (e) {
      alert(e.response?.data?.error || t('admin.ui.err_cancel'))
    } finally {
      setCancelSaving(prev => ({ ...prev, [missionId]: false }))
    }
  }

  const submitClientScore = async () => {
    if (!clientScoreModal || !clientScoreVal) return
    setClientScoreSaving(true)
    try {
      await api.patch(`/api/admin/missions/${clientScoreModal.missionId}/client-score`, { client_score: clientScoreVal })
      setMissions(prev => prev.map(m => m.id === clientScoreModal.missionId ? { ...m, client_score: clientScoreVal } : m))
      setClientScoreModal(null)
      setClientScoreVal(0)
    } catch (e) {
      alert(e.response?.data?.error || t('admin.ui.err_client_rating'))
    } finally {
      setClientScoreSaving(false)
    }
  }

  const openKycModal = (agent) => {
    setKycModal(agent)
    setKycForm({ kyc_status: 'approved', pac_tier: agent.pac_tier || '', notes: '' })
  }

  const submitKyc = async () => {
    if (!kycModal) return
    setKycSaving(true)
    try {
      await api.patch(`/api/admin/pac/agents/${kycModal.id}/kyc`, kycForm)
      setKycModal(null)
      fetchPacAgents()
    } catch { /* silent */ }
    finally { setKycSaving(false) }
  }

  const actionSupervision = async (id, action) => {
    setSupActioning(s => ({ ...s, [id]: true }))
    try {
      await api.post(`/api/pac/admin/supervision/${id}/${action}`)
      fetchPacSupervision()
    } catch { /* silent */ }
    finally { setSupActioning(s => ({ ...s, [id]: false })) }
  }

  const actionBonus = async (id, action) => {
    let body = {}
    if (action === 'pay') {
      const ref = window.prompt(t('admin.ui.prompt_payment_ref'))
      if (!ref) return
      body = { payment_reference: ref }
    }
    setBonusActioning(s => ({ ...s, [id]: true }))
    try {
      await api.post(`/api/pac/admin/bonus/${id}/${action}`, body)
      fetchPacBonus()
    } catch { /* silent */ }
    finally { setBonusActioning(s => ({ ...s, [id]: false })) }
  }

  const openMissionScore = (mission) => {
    setMissionScoreModal(mission)
    setMissionScoreForm({
      admin_score: mission.admin_score || '',
      payment_confirmed: !!mission.payment_confirmed_at,
      stripe_invoice_id: mission.stripe_invoice_id || '',
    })
  }

  const submitMissionScore = async () => {
    if (!missionScoreModal) return
    setMissionScoreSaving(true)
    try {
      const body = {}
      if (missionScoreForm.admin_score)      body.admin_score       = parseInt(missionScoreForm.admin_score, 10)
      if (missionScoreForm.payment_confirmed) body.payment_confirmed = true
      if (missionScoreForm.stripe_invoice_id) body.stripe_invoice_id = missionScoreForm.stripe_invoice_id
      await api.patch(`/api/admin/missions/${missionScoreModal.id}/score`, body)
      setMissions(prev => prev.map(m => m.id === missionScoreModal.id
        ? { ...m, admin_score: body.admin_score || m.admin_score, payment_confirmed_at: body.payment_confirmed ? new Date().toISOString() : m.payment_confirmed_at }
        : m
      ))
      setMissionScoreModal(null)
    } catch { /* silent */ }
    finally { setMissionScoreSaving(false) }
  }

  const KYC_COLORS = {
    pending:   { bg: 'rgba(243,156,18,0.12)',  text: '#f39c12' },
    approved:  { bg: 'rgba(46,204,113,0.12)',  text: '#2ecc71' },
    rejected:  { bg: 'rgba(231,76,60,0.12)',   text: '#ff6b6b' },
    suspended: { bg: 'rgba(160,160,160,0.10)', text: '#888' },
  }
  const TIER_COLORS = { S1: '#4a90e2', S2: '#C9A84C', S3: '#e056fd' }
  const BONUS_COLORS = {
    draft:     { bg: 'rgba(243,156,18,0.12)',  text: '#f39c12' },
    validated: { bg: 'rgba(74,144,226,0.12)',  text: '#4a90e2' },
    paid:      { bg: 'rgba(46,204,113,0.12)',  text: '#2ecc71' },
    suspended: { bg: 'rgba(231,76,60,0.12)',   text: '#ff6b6b' },
    cancelled: { bg: 'rgba(160,160,160,0.10)', text: '#888' },
  }

  const LEVEL_COLORS  = { 0: '#555', 1: '#CD7F32', 2: '#C0C0C0', 3: '#C9A84C' }
  const STATUS_COLORS = {
    available:  { bg: 'rgba(201,168,76,0.12)',  text: '#C9A84C' },
    assigned:   { bg: 'rgba(74,144,226,0.12)',  text: '#4a90e2' },
    completed:  { bg: 'rgba(46,204,113,0.12)',  text: '#2ecc71' },
    cancelled:  { bg: 'rgba(160,160,160,0.10)', text: '#666' },
  }
  const OUTCOME_COLORS = {
    pass:        { bg: 'rgba(46,204,113,0.10)',  text: '#2ecc71' },
    fail:        { bg: 'rgba(231,76,60,0.10)',   text: '#ff6b6b' },
    conditional: { bg: 'rgba(243,156,18,0.10)',  text: '#f39c12' },
  }

  const G = {
    page:    { minHeight: '100vh', background: '#111', fontFamily: 'sans-serif', color: '#eee' },
    nav:     { background: '#1a1a1a', borderBottom: '1px solid #333', padding: '0.6rem 2rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between', minHeight: '60px' },
    logo:    { color: '#C9A84C', fontWeight: '900', fontSize: '1.2rem', letterSpacing: '0.1em' },
    main:    { maxWidth: '1200px', margin: '0 auto', padding: '2rem 1.5rem' },
    card:    { background: '#1a1a1a', border: '1px solid #333', borderRadius: '12px', padding: '1.5rem', marginBottom: '1.5rem' },
    btn:     { background: 'linear-gradient(135deg,#C9A84C,#9A7B2E)', color: '#111', padding: '0.55rem 1.1rem', borderRadius: '6px', border: 'none', fontWeight: '700', cursor: 'pointer', fontSize: '0.8rem' },
    outline: { background: 'transparent', color: '#C9A84C', padding: '0.55rem 1.1rem', borderRadius: '6px', border: '1px solid #C9A84C', fontWeight: '600', cursor: 'pointer', fontSize: '0.8rem' },
    inp:     { padding: '0.55rem 0.9rem', background: '#1f1f1f', border: '1px solid #2e2e2e', borderRadius: '6px', color: '#fff', fontSize: '0.875rem', outline: 'none' },
    th:      { color: '#555', fontSize: '0.7rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', padding: '0.5rem 0.75rem', textAlign: 'left', borderBottom: '1px solid #222' },
    td:      { padding: '0.6rem 0.75rem', fontSize: '0.8rem', color: '#ccc', borderBottom: '1px solid #1a1a1a', verticalAlign: 'middle' },
  }

  const TABS = [
    { id: 'overview',  label: t('admin.tabs.overview') },
    { id: 'finance',   label: t('admin.tabs.finance') },
    { id: 'users',     label: t('admin.tabs.users') },
    { id: 'companies', label: t('admin.tabs.companies') },
    { id: 'missions',  label: t('admin.tabs.missions') },
    { id: 'pac',       label: t('admin.ui.pac_network') },
    { id: 'disputes',  label: t('admin.tabs.disputes') },
    { id: 'fraud',     label: t('admin.tabs.fraud') },
    { id: 'audit',     label: t('admin.tabs.audit') },
    { id: 'metrics',   label: t('dashboard.tabs.metrics') },
    { id: 'map',       label: t('admin.tabs.map') },
  ]

  return (
    <div style={G.page}>
      <div className="admin-mobile-notice" style={{ background: '#1a1a1a', borderBottom: '2px solid #C9A84C', padding: '0.75rem 1rem', textAlign: 'center', fontSize: '0.85rem', color: '#C9A84C', fontWeight: '600' }}>
        ⚠️ {t('admin.ui.mobile_notice')}
      </div>
      <nav style={G.nav}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={G.logo}>{t('admin.title')}</div>
          <div style={{ width: '1px', height: '24px', background: '#333' }} />
          <div style={{ color: '#555', fontSize: '0.75rem', letterSpacing: '0.08em' }}>MyDD</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <LanguageSwitcher />
          <button onClick={handleLogout} style={{ ...G.outline, padding: '0.4rem 0.9rem', fontSize: '0.8rem' }}>{t('nav.logout')}</button>
        </div>
      </nav>

      <main style={G.main}>
        {/* Tabs */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem', marginBottom: '2rem', borderBottom: '1px solid #222' }}>
          {TABS.map(({ id, label }) => (
            <button key={id} onClick={() => setTab(id)} style={{
              padding: '0.75rem 1.5rem', background: 'transparent', border: 'none', cursor: 'pointer',
              color: tab === id ? '#C9A84C' : '#555',
              borderBottom: tab === id ? '2px solid #C9A84C' : '2px solid transparent',
              fontWeight: tab === id ? '700' : '400',
              fontSize: '0.85rem', letterSpacing: '0.05em', textTransform: 'uppercase',
            }}>{label}</button>
          ))}
        </div>

        {/* Shown on every tab until 2FA is on: admin write routes require it */}
        <AdminTwoFactor />

        {/* Business metrics (admin-only: includes revenue) */}
        {tab === 'map' && <CompanyMap />}

        {tab === 'finance' && <AdminFinance />}

        {tab === 'metrics' && (
          <>
            <LiveTestPaymentCard />
            <MetricsDashboard />
          </>
        )}

        {/* Overview */}
        {tab === 'overview' && stats && (
          <div style={{ marginBottom: '2rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {/* Core stats */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem' }}>
              {[
                { label: t('admin.stats.total_users'),    value: stats.users?.total,     color: '#C9A84C' },
                { label: t('admin.stats.new_30d'),        value: stats.users?.last_30d,  color: '#4a90e2' },
                { label: t('admin.stats.total_companies'),value: stats.companies?.total, color: '#888' },
                { label: t('admin.stats.certified'),      value: stats.companies?.certified, color: '#4CAF50' },
                { label: t('admin.stats.revenue'),        value: `$${stats.revenue?.total_usd}`, color: '#C9A84C' },
              ].map(item => (
                <div key={item.label} style={{ ...G.card, marginBottom: 0, position: 'relative', overflow: 'hidden' }}>
                  <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '3px', background: `linear-gradient(90deg,${item.color},transparent)` }} />
                  <div style={{ color: '#555', fontSize: '0.7rem', fontWeight: '700', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: '0.5rem' }}>{item.label}</div>
                  <div style={{ color: item.color, fontSize: '2rem', fontWeight: '900' }}>{item.value}</div>
                </div>
              ))}
            </div>

            {/* PAC Network stats */}
            {stats.pac && (
              <div>
                <div style={{ color: '#444', fontSize: '0.68rem', fontWeight: '700', letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: '0.75rem' }}>{t('admin.ui.pac_network')}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }}>
                  {[
                    { label: 'S1 Associate',  value: stats.pac.s1,                  color: '#888' },
                    { label: 'S2 Certified',  value: stats.pac.s2,                  color: '#4a90e2' },
                    { label: 'S3 Senior',     value: stats.pac.s3,                  color: '#C9A84C' },
                    { label: '🎯 ' + t('admin.ui.eligible_upgrade'), value: stats.pac.eligible_for_upgrade, color: '#4CAF50' },
                    { label: '⚠️ ' + t('admin.ui.suspended'),  value: stats.pac.suspended,           color: '#ff6b6b' },
                  ].map(item => (
                    <div key={item.label} style={{ background: '#111', border: '1px solid #1e1e1e', borderRadius: '10px', padding: '0.85rem 1rem', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '2px', background: `linear-gradient(90deg,${item.color},transparent)` }} />
                      <div style={{ color: '#444', fontSize: '0.68rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{item.label}</div>
                      <div style={{ color: item.color, fontSize: '1.6rem', fontWeight: '900' }}>{item.value ?? '—'}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Missions stats */}
            {stats.missions && (
              <div>
                <div style={{ color: '#444', fontSize: '0.68rem', fontWeight: '700', letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: '0.75rem' }}>{t('admin.tabs.missions')}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.75rem' }}>
                  {[
                    { label: t('admin.ui.status_available'), value: stats.missions.available,  color: '#4a90e2' },
                    { label: t('admin.ui.status_assigned'),   value: stats.missions.assigned,   color: '#C9A84C' },
                    { label: t('admin.ui.status_completed'),   value: stats.missions.completed,  color: '#4CAF50' },
                    { label: t('admin.ui.status_cancelled'),    value: stats.missions.cancelled,  color: '#555' },
                  ].map(item => (
                    <div key={item.label} style={{ background: '#111', border: '1px solid #1e1e1e', borderRadius: '10px', padding: '0.85rem 1rem', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '2px', background: `linear-gradient(90deg,${item.color},transparent)` }} />
                      <div style={{ color: '#444', fontSize: '0.68rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{item.label}</div>
                      <div style={{ color: item.color, fontSize: '1.6rem', fontWeight: '900' }}>{item.value ?? '—'}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Users */}
        {tab === 'users' && (
          <div style={G.card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ fontWeight: '700', fontSize: '1rem' }}>{t('admin.users.title')}</div>
              <form onSubmit={handleSearch} style={{ display: 'flex', gap: '0.5rem' }}>
                <input style={G.inp} placeholder={t('admin.search_placeholder')} value={q} onChange={e => setQ(e.target.value)} />
                <button type="submit" style={G.btn}>⌕</button>
              </form>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={G.th}>ID</th>
                    <th style={G.th}>{t('admin.users.name')}</th>
                    <th style={G.th}>{t('admin.users.email')}</th>
                    <th style={G.th}>{t('admin.users.role')}</th>
                    <th style={G.th}>{t('admin.users.joined')}</th>
                    <th style={G.th}>{t('admin.users.last_login')}</th>
                  </tr>
                </thead>
                <tbody>
                  {users.length === 0 && (
                    <tr><td colSpan={6} style={{ ...G.td, textAlign: 'center', color: '#444' }}>{t('admin.no_data')}</td></tr>
                  )}
                  {users.map(u => (
                    <tr key={u.id} style={{ background: 'transparent' }}>
                      <td style={{ ...G.td, color: '#555' }}>{u.id}</td>
                      <td style={G.td}>{u.name}</td>
                      <td style={{ ...G.td, color: '#888' }}>{u.email}</td>
                      <td style={G.td}>
                        <span style={{ background: '#1f1f1f', borderRadius: '4px', padding: '0.2rem 0.5rem', fontSize: '0.7rem', fontWeight: '700', color: u.role === 'admin' ? '#ff6b6b' : u.role === 'pac' ? '#C9A84C' : '#888', letterSpacing: '0.05em' }}>
                          {u.role?.toUpperCase()}
                        </span>
                      </td>
                      <td style={{ ...G.td, color: '#555' }}>{u.created_at ? new Date(u.created_at).toLocaleDateString() : '—'}</td>
                      <td style={{ ...G.td, color: '#555' }}>{u.last_login ? new Date(u.last_login).toLocaleString() : t('admin.users.never')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar pag={pagination.users} onPage={p => fetchUsers(p)} G={G} />
          </div>
        )}

        {/* Companies */}
        {tab === 'companies' && (
          <div style={G.card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ fontWeight: '700', fontSize: '1rem' }}>{t('admin.companies.title')}</div>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  onClick={exportCompaniesCSV}
                  disabled={exportingCSV}
                  style={{ ...G.outline, padding: '0.4rem 0.9rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  {exportingCSV ? '…' : '↓'} {t('admin.fraud.export_csv')}
                </button>
                <form onSubmit={handleSearch} style={{ display: 'flex', gap: '0.5rem' }}>
                  <input style={G.inp} placeholder={t('admin.search_placeholder')} value={q} onChange={e => setQ(e.target.value)} />
                  <button type="submit" style={G.btn}>⌕</button>
                </form>
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={G.th}>ID</th>
                    <th style={G.th}>{t('admin.companies.name')}</th>
                    <th style={G.th}>{t('admin.companies.email')}</th>
                    <th style={G.th}>{t('admin.companies.country')}</th>
                    <th style={G.th}>{t('admin.companies.sector')}</th>
                    <th style={G.th}>{t('admin.companies.level')}</th>
                    <th style={G.th}>{t('admin.companies.set_level')}</th>
                    <th style={G.th}>{t('admin.ui.docs')}</th>
                    <th style={G.th}>{t('admin.companies.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {companies.length === 0 && (
                    <tr><td colSpan={9} style={{ ...G.td, textAlign: 'center', color: '#444' }}>{t('admin.no_data')}</td></tr>
                  )}
                  {companies.map(c => {
                    const lvlColor = LEVEL_COLORS[c.certification_level] || '#555'
                    const inputVal = levelInputs[c.id] !== undefined ? levelInputs[c.id] : c.certification_level
                    return (
                      <React.Fragment key={c.id}>
                      <tr>
                        <td style={{ ...G.td, color: '#555' }}>{c.id}</td>
                        <td style={{ ...G.td, fontWeight: '600' }}>{c.company_name || c.name}</td>
                        <td style={{ ...G.td, color: '#666' }}>{c.email}</td>
                        <td style={G.td}>{c.country || '—'}</td>
                        <td style={{ ...G.td, color: '#666' }}>{c.sector || c.industry || '—'}</td>
                        <td style={G.td}>
                          <span style={{ color: lvlColor, fontWeight: '700' }}>L{c.certification_level}</span>
                        </td>
                        <td style={{ ...G.td }}>
                          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                            <select
                              value={inputVal}
                              onChange={e => setLevelInputs(li => ({ ...li, [c.id]: e.target.value }))}
                              style={{ ...G.inp, padding: '0.3rem 0.5rem', fontSize: '0.8rem' }}
                            >
                              {[0,1,2,3].map(l => <option key={l} value={l}>L{l}</option>)}
                            </select>
                            <button
                              onClick={() => setCompanyLevel(c.id, inputVal !== undefined ? inputVal : c.certification_level)}
                              disabled={saving[c.id]}
                              style={{ ...G.btn, padding: '0.3rem 0.7rem', fontSize: '0.75rem' }}
                            >
                              {saving[c.id] ? t('admin.saving') : t('admin.save')}
                            </button>
                          </div>
                          {levelErrors[c.id] && (
                            <div data-testid={`level-error-${c.id}`} style={{ color: '#ff6b6b', fontSize: '0.7rem', marginTop: '0.3rem', maxWidth: '260px' }}>{levelErrors[c.id]}</div>
                          )}
                        </td>
                        <td style={{ ...G.td }}>
                          <button
                            onClick={() => loadCompanyDocs(c.id)}
                            style={{ background: 'transparent', color: '#4a90e2', border: '1px solid rgba(74,144,226,0.25)', padding: '0.2rem 0.5rem', borderRadius: '4px', cursor: 'pointer', fontSize: '0.7rem' }}
                          >
                            {t('admin.ui.docs')} {expandedDocs === c.id ? '▲' : '▼'}
                          </button>
                        </td>
                        <td style={{ ...G.td }}>
                          {c.suspended_at ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                              <span style={{ background: 'rgba(231,76,60,0.12)', color: '#ff6b6b', borderRadius: '4px', padding: '0.15rem 0.5rem', fontSize: '0.65rem', fontWeight: '700', letterSpacing: '0.06em' }}>{t('admin.ui.suspended_badge')}</span>
                              <button
                                onClick={() => toggleSuspend(c.id, true)}
                                disabled={suspending[c.id]}
                                style={{ ...G.outline, padding: '0.2rem 0.5rem', fontSize: '0.65rem', color: '#2ecc71', border: '1px solid #2ecc7144' }}
                              >
                                {suspending[c.id] ? '…' : t('admin.companies.unsuspend')}
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => { setSuspendModal({ companyId: c.id, companyName: c.company_name || c.name }); setSuspendReason('') }}
                              style={{ ...G.outline, padding: '0.2rem 0.5rem', fontSize: '0.65rem', color: '#ff6b6b', border: '1px solid rgba(231,76,60,0.3)' }}
                            >
                              {t('admin.companies.suspend')}
                            </button>
                          )}
                          <div style={{ marginTop: '0.35rem' }}>
                            {c.domain_override_reason ? (
                              <button
                                data-testid={`domain-override-clear-${c.id}`}
                                title={c.domain_override_reason}
                                onClick={() => saveDomainOverride(c.id, null)}
                                disabled={domainSaving}
                                style={{ ...G.outline, padding: '0.2rem 0.5rem', fontSize: '0.65rem', color: '#C9A84C', border: '1px solid rgba(201,168,76,0.35)' }}
                              >
                                {t('admin.companies.domain_override_active')} ✕
                              </button>
                            ) : (
                              <button
                                data-testid={`domain-override-open-${c.id}`}
                                onClick={() => { setDomainModal({ companyId: c.id, companyName: c.company_name || c.name }); setDomainReason(''); setDomainError('') }}
                                style={{ ...G.outline, padding: '0.2rem 0.5rem', fontSize: '0.65rem', color: '#888', border: '1px solid #333' }}
                              >
                                {t('admin.companies.domain_override')}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {/* Expanded docs panel */}
                      {expandedDocs === c.id && (
                        <tr key={`docs-${c.id}`}>
                          <td colSpan={9} style={{ background: 'rgba(74,144,226,0.04)', padding: '0.75rem 1rem', borderBottom: '1px solid #1a1a1a' }}>
                            <div style={{ fontWeight: '700', fontSize: '0.75rem', color: '#4a90e2', marginBottom: '0.6rem', letterSpacing: '0.08em', textTransform: 'uppercase' }}>{t('admin.ui.documents')} — {c.company_name || c.name}</div>
                            {!(companyDocs[c.id]?.length) ? (
                              <div style={{ color: '#444', fontSize: '0.8rem' }}>{t('admin.ui.no_documents')}</div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                {(companyDocs[c.id] || []).map(doc => (
                                  <div key={doc.id} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', background: '#111', borderRadius: '6px', padding: '0.5rem 0.75rem' }}>
                                    <div style={{ flex: 1, minWidth: '140px' }}>
                                      <div style={{ color: '#ccc', fontSize: '0.8rem' }}>{doc.original_name}</div>
                                      <div style={{ color: '#555', fontSize: '0.7rem' }}>{doc.doc_type} · {(doc.size_bytes / 1024).toFixed(0)} KB</div>
                                      {doc.review_note && <div style={{ color: '#666', fontSize: '0.7rem', marginTop: '0.1rem' }}>{doc.review_note}</div>}
                                    </div>
                                    <span style={{ fontSize: '0.65rem', fontWeight: '700', padding: '0.15rem 0.5rem', borderRadius: '4px', textTransform: 'uppercase',
                                      background: doc.status === 'approved' ? 'rgba(46,204,113,0.1)' : doc.status === 'rejected' ? 'rgba(231,76,60,0.1)' : 'rgba(243,156,18,0.1)',
                                      color: doc.status === 'approved' ? '#2ecc71' : doc.status === 'rejected' ? '#ff6b6b' : '#f39c12' }}>
                                      {doc.status}
                                    </span>
                                    <a href={`/api/documents/${doc.id}/file`} target="_blank" rel="noreferrer" style={{ color: '#555', fontSize: '0.75rem', border: '1px solid #2a2a2a', padding: '0.2rem 0.5rem', borderRadius: '4px', textDecoration: 'none' }}>↗</a>
                                    {doc.status !== 'approved' && (
                                      <button disabled={docReviewing[doc.id]} onClick={() => reviewDoc(doc.id, c.id, 'approved')} style={{ ...G.btn, padding: '0.2rem 0.6rem', fontSize: '0.65rem' }}>
                                        {docReviewing[doc.id] ? '…' : '✓ ' + t('admin.ui.approve')}
                                      </button>
                                    )}
                                    {doc.status !== 'rejected' && (
                                      <button disabled={docReviewing[doc.id]} onClick={() => reviewDoc(doc.id, c.id, 'rejected')} style={{ ...G.outline, padding: '0.2rem 0.6rem', fontSize: '0.65rem', color: '#ff6b6b', border: '1px solid rgba(231,76,60,0.3)' }}>
                                        ✕ {t('admin.ui.reject')}
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBar pag={pagination.companies} onPage={p => fetchCompanies(p)} G={G} />
          </div>
        )}

        {/* Missions */}
        {tab === 'missions' && (
          <div style={G.card}>
            {/* Header + create button */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ fontWeight: '700', fontSize: '1rem' }}>{t('admin.missions.title')}</div>
              <button onClick={() => setCreateMissionModal(true)} style={{ ...G.btn, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                ＋ {t('admin.ui.new_mission')}
              </button>
            </div>

            {/* Filter bar */}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '1.25rem', padding: '0.75rem', background: 'rgba(255,255,255,0.02)', borderRadius: '8px', border: '1px solid #1e1e1e' }}>
              <input
                type="text"
                placeholder={'🔍 ' + t('admin.ui.search_placeholder')}
                value={missionFilter.q}
                onChange={e => setMissionFilter(f => ({ ...f, q: e.target.value }))}
                onKeyDown={e => e.key === 'Enter' && fetchMissions(1)}
                style={{ ...G.inp, minWidth: '160px', flex: '1' }}
              />
              <select
                value={missionFilter.status}
                onChange={e => setMissionFilter(f => ({ ...f, status: e.target.value }))}
                style={{ ...G.inp, fontSize: '0.75rem' }}
              >
                <option value="">{t('admin.ui.all_statuses')}</option>
                <option value="available">{t('admin.ui.status_available')}</option>
                <option value="assigned">{t('admin.ui.status_assigned')}</option>
                <option value="completed">{t('admin.ui.status_completed')}</option>
                <option value="cancelled">{t('admin.ui.status_cancelled')}</option>
              </select>
              <select
                value={missionFilter.tier_required}
                onChange={e => setMissionFilter(f => ({ ...f, tier_required: e.target.value }))}
                style={{ ...G.inp, fontSize: '0.75rem' }}
              >
                <option value="">{t('admin.ui.all_tiers')}</option>
                <option value="S1">S1</option>
                <option value="S2">S2</option>
                <option value="S3">S3</option>
              </select>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', color: '#777', fontSize: '0.75rem', cursor: 'pointer', userSelect: 'none' }}>
                <input
                  type="checkbox"
                  checked={missionFilter.unassigned}
                  onChange={e => setMissionFilter(f => ({ ...f, unassigned: e.target.checked }))}
                  style={{ accentColor: '#C9A84C' }}
                />
                {t('admin.ui.unassigned')}
              </label>
              <button
                onClick={() => fetchMissions(1)}
                style={{ ...G.btn, padding: '0.4rem 1rem', fontSize: '0.75rem' }}
              >
                {t('admin.ui.filter')}
              </button>
              <button
                onClick={() => {
                  const reset = { status: '', q: '', unassigned: false, tier_required: '' }
                  setMissionFilter(reset)
                  fetchMissions(1, reset)
                }}
                style={{ ...G.outline, padding: '0.4rem 0.8rem', fontSize: '0.75rem', color: '#555' }}
              >
                ✕ {t('admin.ui.reset')}
              </button>
            </div>

            {/* Create mission modal */}
            {createMissionModal && (
              <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
                <div style={{ background: '#161616', border: '1px solid #333', borderRadius: '14px', padding: '2rem', width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
                    <div style={{ fontWeight: '800', fontSize: '1rem', color: '#eee' }}>{t('admin.ui.create_mission')}</div>
                    <button onClick={() => setCreateMissionModal(false)} style={{ background: 'transparent', border: 'none', color: '#555', cursor: 'pointer', fontSize: '1.2rem' }}>✕</button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    {[
                      { key: 'title',        label: t('admin.ui.f_title') + ' *', type: 'text',   ph: t('admin.ui.ph_title') },
                      { key: 'company_name', label: t('admin.ui.f_company'), type: 'text',   ph: t('admin.ui.ph_company') },
                      { key: 'location',     label: t('admin.ui.f_location'),       type: 'text',   ph: 'Paris, France' },
                      { key: 'type',         label: t('admin.ui.f_type'),    type: 'text',   ph: 'supply_chain, esg, finance…' },
                      { key: 'fee_usd',      label: t('admin.ui.f_fee'),     type: 'number', ph: t('admin.ui.ph_fee_grid') },
                      { key: 'due_date',     label: t('admin.ui.f_due'),        type: 'date',   ph: '' },
                    ].map(({ key, label, type, ph }) => (
                      <div key={key}>
                        <label style={{ display: 'block', color: '#666', fontSize: '0.72rem', fontWeight: '600', marginBottom: '0.3rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</label>
                        <input type={type} placeholder={ph} value={createMissionForm[key]}
                          onChange={e => setCreateMissionForm(f => ({ ...f, [key]: e.target.value }))}
                          style={{ ...G.inp, width: '100%', boxSizing: 'border-box' }} />
                      </div>
                    ))}
                    <div>
                      <label style={{ display: 'block', color: '#666', fontSize: '0.72rem', fontWeight: '600', marginBottom: '0.3rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{t('admin.ui.f_level')}</label>
                      <select value={createMissionForm.level} onChange={e => setCreateMissionForm(f => ({ ...f, level: e.target.value, pac_tier_required: `S${e.target.value}` }))} style={{ ...G.inp, width: '100%' }}>
                        <option value="1">{t('admin.ui.level_1')}</option>
                        <option value="2">{t('admin.ui.level_2')}</option>
                        <option value="3">{t('admin.ui.level_3')}</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', color: '#666', fontSize: '0.72rem', fontWeight: '600', marginBottom: '0.3rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{t('admin.ui.f_tier')}</label>
                      <select value={createMissionForm.pac_tier_required} onChange={e => setCreateMissionForm(f => ({ ...f, pac_tier_required: e.target.value }))} style={{ ...G.inp, width: '100%' }}>
                        <option value="S1">S1 Associate</option>
                        <option value="S2">S2 Certified</option>
                        <option value="S3">S3 Senior</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', color: '#666', fontSize: '0.72rem', fontWeight: '600', marginBottom: '0.3rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{t('admin.ui.f_description')}</label>
                      <textarea rows={3} placeholder={t('admin.ui.ph_description')} value={createMissionForm.description}
                        onChange={e => setCreateMissionForm(f => ({ ...f, description: e.target.value }))}
                        style={{ ...G.inp, width: '100%', resize: 'vertical', boxSizing: 'border-box' }} />
                    </div>
                    <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
                      <button onClick={() => setCreateMissionModal(false)} style={{ ...G.outline, padding: '0.6rem 1.25rem' }}>{t('admin.cancel')}</button>
                      <button onClick={createMission} disabled={createMissionSaving || !createMissionForm.title.trim()} style={{ ...G.btn, padding: '0.6rem 1.5rem', opacity: createMissionSaving ? 0.7 : 1 }}>
                        {createMissionSaving ? '…' : t('admin.ui.create')}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Assign agent modal */}
            {assignModal && (
              <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
                <div style={{ background: '#161616', border: '1px solid #333', borderRadius: '14px', padding: '1.75rem', width: '100%', maxWidth: '400px' }}>
                  <div style={{ fontWeight: '800', fontSize: '1rem', color: '#eee', marginBottom: '1.25rem' }}>{t('admin.ui.assign_mission')} #{assignModal.missionId}</div>
                  <div style={{ marginBottom: '1rem' }}>
                    <label style={{ display: 'block', color: '#666', fontSize: '0.72rem', fontWeight: '600', marginBottom: '0.4rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{t('admin.ui.assign_agent_id')}</label>
                    <input type="number" placeholder="42" value={assignAgentId}
                      onChange={e => setAssignAgentId(e.target.value)}
                      style={{ ...G.inp, width: '100%', boxSizing: 'border-box' }} />
                    <div style={{ color: '#444', fontSize: '0.7rem', marginTop: '0.3rem' }}>{t('admin.ui.assign_hint')}</div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
                    <button onClick={() => { setAssignModal(null); setAssignAgentId('') }} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
                    <button onClick={() => assignMission(assignModal.missionId)} disabled={assignSaving[assignModal.missionId] || !assignAgentId}
                      style={{ ...G.btn, padding: '0.5rem 1.25rem', opacity: assignSaving[assignModal.missionId] ? 0.7 : 1 }}>
                      {assignSaving[assignModal.missionId] ? '…' : '✓ ' + t('admin.ui.assign')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Client score modal */}
            {clientScoreModal && (
              <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
                <div style={{ background: '#161616', border: '1px solid #333', borderRadius: '14px', padding: '1.75rem', width: '100%', maxWidth: '380px' }}>
                  <div style={{ fontWeight: '800', fontSize: '1rem', color: '#eee', marginBottom: '0.5rem' }}>{t('admin.ui.client_rating')} — Mission #{clientScoreModal.missionId}</div>
                  <div style={{ color: '#555', fontSize: '0.8rem', marginBottom: '1.25rem' }}>{t('admin.ui.agent')}: {clientScoreModal.pacName}</div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem', justifyContent: 'center' }}>
                    {[1,2,3,4,5].map(n => (
                      <button key={n} onClick={() => setClientScoreVal(n)}
                        style={{ width: '48px', height: '48px', borderRadius: '8px', border: `2px solid ${clientScoreVal === n ? '#C9A84C' : '#2a2a2a'}`, background: clientScoreVal === n ? 'rgba(201,168,76,0.15)' : '#111', color: clientScoreVal === n ? '#C9A84C' : '#555', fontWeight: '800', fontSize: '1.1rem', cursor: 'pointer' }}>
                        {n}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
                    <button onClick={() => { setClientScoreModal(null); setClientScoreVal(0) }} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
                    <button onClick={submitClientScore} disabled={clientScoreSaving || !clientScoreVal}
                      style={{ ...G.btn, padding: '0.5rem 1.25rem', opacity: clientScoreSaving ? 0.7 : 1 }}>
                      {clientScoreSaving ? '…' : '✓ ' + t('admin.save')}
                    </button>
                  </div>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {missions.length === 0 && (
                <div style={{ ...G.td, textAlign: 'center', color: '#444', padding: '2rem' }}>{t('admin.no_data')}</div>
              )}
              {missions.map(m => {
                const sc   = STATUS_COLORS[m.status] || STATUS_COLORS.available
                const oc   = m.outcome ? (OUTCOME_COLORS[m.outcome] || OUTCOME_COLORS.pass) : null
                const sel  = missionStatus[m.id] !== undefined ? missionStatus[m.id] : m.status
                const isExpanded = expandedReport === m.id

                return (
                  <div key={m.id} style={{ background: '#141414', border: '1px solid #222', borderRadius: '10px', overflow: 'hidden' }}>
                    {/* Main row */}
                    <div style={{ padding: '0.9rem 1.1rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ flex: 1, minWidth: '160px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.2rem' }}>
                          <span style={{ color: '#444', fontSize: '0.7rem' }}>#{m.id}</span>
                          <span style={{ fontWeight: '700', fontSize: '0.9rem', color: '#eee' }}>{m.company_name || '—'}</span>
                        </div>
                        <div style={{ color: '#555', fontSize: '0.75rem' }}>{m.location || '—'}{m.type ? ` · ${m.type}` : ''}</div>
                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                          {m.pac_name && <div style={{ color: '#555', fontSize: '0.7rem' }}>PAC: {m.pac_name}</div>}
                          {m.pac_tier_required && m.pac_tier_required !== 'S1' && (
                            <span style={{ fontSize: '0.6rem', background: 'rgba(74,144,226,0.1)', color: '#4a90e2', padding: '0.1rem 0.4rem', borderRadius: '4px', fontWeight: '700' }}>
                              {m.pac_tier_required}+
                            </span>
                          )}
                          {m.due_date && (
                            <span style={{ fontSize: '0.6rem', color: '#555' }}>
                              📅 {new Date(m.due_date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}
                            </span>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        {/* Status badge */}
                        <span style={{ borderRadius: '4px', padding: '0.2rem 0.6rem', fontSize: '0.65rem', fontWeight: '700', letterSpacing: '0.06em', textTransform: 'uppercase', background: sc.bg, color: sc.text }}>
                          {m.status}
                        </span>

                        {/* Outcome badge */}
                        {oc && (
                          <span style={{ borderRadius: '4px', padding: '0.2rem 0.6rem', fontSize: '0.65rem', fontWeight: '700', letterSpacing: '0.06em', textTransform: 'uppercase', background: oc.bg, color: oc.text }}>
                            {m.outcome}
                          </span>
                        )}

                        {/* Fee */}
                        <span style={{ color: '#C9A84C', fontSize: '0.8rem', fontWeight: '700' }}>{m.fee_usd != null ? `$${m.fee_usd}` : '—'}</span>

                        {/* View report link (completed missions) */}
                        {m.status === 'completed' && (
                          <Link to={`/pac/missions/${m.id}/report`} target="_blank" style={{ color: '#4a90e2', fontSize: '0.7rem', border: '1px solid rgba(74,144,226,0.25)', padding: '0.2rem 0.5rem', borderRadius: '4px', textDecoration: 'none' }}>
                            {t('admin.ui.report')} ↗
                          </Link>
                        )}

                        {/* Admin score badge */}
                        {m.admin_score && (
                          <span style={{ background: 'rgba(201,168,76,0.12)', color: '#C9A84C', fontSize: '0.65rem', fontWeight: '700', padding: '0.15rem 0.5rem', borderRadius: '4px' }}>
                            ★ {m.admin_score}/5
                          </span>
                        )}
                        {m.payment_confirmed_at && (
                          <span style={{ background: 'rgba(46,204,113,0.1)', color: '#2ecc71', fontSize: '0.65rem', fontWeight: '700', padding: '0.15rem 0.5rem', borderRadius: '4px' }}>
                            ✓ {t('admin.ui.paid')}
                          </span>
                        )}

                        {/* Score mission button (completed PAC missions) */}
                        {m.status === 'completed' && m.pac_name && (
                          <button
                            onClick={() => openMissionScore(m)}
                            style={{ ...G.outline, padding: '0.2rem 0.6rem', fontSize: '0.65rem', color: '#e056fd', border: '1px solid rgba(224,86,253,0.3)' }}
                          >
                            ⭐ {t('admin.ui.score')}
                          </button>
                        )}

                        {/* Client score button */}
                        {m.status === 'completed' && !m.client_score && (
                          <button
                            onClick={() => { setClientScoreModal({ missionId: m.id, pacName: m.pac_name || '—' }); setClientScoreVal(0) }}
                            style={{ ...G.outline, padding: '0.2rem 0.6rem', fontSize: '0.65rem', color: '#f39c12', border: '1px solid rgba(243,156,18,0.3)' }}
                          >
                            👤 {t('admin.ui.client_rating')}
                          </button>
                        )}
                        {m.client_score && (
                          <span style={{ background: 'rgba(243,156,18,0.1)', color: '#f39c12', fontSize: '0.65rem', fontWeight: '700', padding: '0.15rem 0.5rem', borderRadius: '4px' }}>
                            👤 {m.client_score}/5
                          </span>
                        )}

                        {/* Assign button (available missions) */}
                        {m.status === 'available' && (
                          <button
                            onClick={() => setAssignModal({ missionId: m.id })}
                            style={{ ...G.btn, padding: '0.2rem 0.6rem', fontSize: '0.65rem' }}
                          >
                            👤 {t('admin.ui.assign')}
                          </button>
                        )}

                        {/* Cancel button */}
                        {!['completed','cancelled'].includes(m.status) && (
                          <button
                            disabled={cancelSaving[m.id]}
                            onClick={() => cancelMission(m.id)}
                            style={{ ...G.outline, padding: '0.2rem 0.6rem', fontSize: '0.65rem', color: '#ff6b6b', border: '1px solid rgba(231,76,60,0.25)', opacity: cancelSaving[m.id] ? 0.5 : 1 }}
                          >
                            {cancelSaving[m.id] ? '…' : '✕ ' + t('admin.cancel')}
                          </button>
                        )}

                        {/* Verify link */}
                        {m.company_id && (
                          <Link to={`/verify/${m.company_id}`} target="_blank" style={{ color: '#555', fontSize: '0.7rem', border: '1px solid #2a2a2a', padding: '0.2rem 0.5rem', borderRadius: '4px', textDecoration: 'none' }}>
                            🔗
                          </Link>
                        )}

                        {/* Report expand button */}
                        {m.report_text && (
                          <button onClick={() => setExpandedReport(isExpanded ? null : m.id)} style={{ background: 'transparent', color: '#555', border: '1px solid #2a2a2a', padding: '0.2rem 0.6rem', borderRadius: '4px', cursor: 'pointer', fontSize: '0.7rem' }}>
                            {isExpanded ? '▲ ' : '▼ '}{t('admin.missions.report')}
                          </button>
                        )}

                        {/* Status change */}
                        <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                          <select
                            value={sel}
                            onChange={e => setMissionStatus(ms => ({ ...ms, [m.id]: e.target.value }))}
                            style={{ ...G.inp, padding: '0.25rem 0.5rem', fontSize: '0.7rem' }}
                          >
                            {['available','assigned','completed','cancelled'].map(s => (
                              <option key={s} value={s}>{s}</option>
                            ))}
                          </select>
                          <button
                            onClick={() => updateMissionStatus(m.id, sel)}
                            disabled={statusSaving[m.id] || sel === m.status}
                            style={{ ...G.btn, padding: '0.25rem 0.6rem', fontSize: '0.7rem', opacity: sel === m.status ? 0.4 : 1 }}
                          >
                            {statusSaving[m.id] ? '…' : t('admin.save')}
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Report text (expandable) */}
                    {isExpanded && m.report_text && (
                      <div style={{ borderTop: '1px solid #1c1c1c', padding: '0.9rem 1.1rem', background: 'rgba(46,204,113,0.02)' }}>
                        <div style={{ color: '#444', fontSize: '0.65rem', fontWeight: '700', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{t('admin.missions.report')}</div>
                        <div style={{ color: '#777', fontSize: '0.8rem', lineHeight: 1.6 }}>{m.report_text}</div>
                        {m.completed_at && (
                          <div style={{ color: '#333', fontSize: '0.7rem', marginTop: '0.5rem' }}>
                            {new Date(m.completed_at).toLocaleString()}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <PaginationBar pag={pagination.missions} onPage={p => fetchMissions(p)} G={G} />
          </div>
        )}

        {/* ── PAC Network Tab ───────────────────────────────────────────── */}
        {tab === 'pac' && (
          <div>
            {/* Sub-tabs */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1.5rem' }}>
              {[
                { id: 'agents',     label: '👤 ' + t('admin.ui.agents_kyc') },
                { id: 'supervision',label: '🔗 ' + t('admin.ui.supervision_requests') },
                { id: 'bonus',      label: '💰 ' + t('admin.ui.bonus_statements') },
                { id: 'network',    label: '🌳 ' + t('admin.net.tab') },
              ].map(({ id, label }) => (
                <button key={id} onClick={() => setPacSubTab(id)} style={{
                  padding: '0.5rem 1.1rem', borderRadius: '8px', border: 'none', cursor: 'pointer', fontSize: '0.8rem', fontWeight: pacSubTab === id ? '700' : '500',
                  background: pacSubTab === id ? 'rgba(201,168,76,0.15)' : '#1a1a1a',
                  color: pacSubTab === id ? '#C9A84C' : '#555',
                  outline: pacSubTab === id ? '1px solid rgba(201,168,76,0.3)' : '1px solid #222',
                }}>{label}</button>
              ))}
            </div>

            {pacSubTab === 'network' && <AdminPacNetwork />}

            {/* Agents & KYC */}
            {pacSubTab === 'agents' && pacAgentView && (
              <AdminPacAgent pacId={pacAgentView} onClose={() => setPacAgentView(null)} />
            )}
            {pacSubTab === 'agents' && (
              <div style={G.card}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div style={{ fontWeight: '700', fontSize: '1rem' }}>{t('admin.ui.kyc_queue')}</div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <select value={pacAgentFilter.tier} onChange={e => setPacAgentFilter(f => ({ ...f, tier: e.target.value }))} style={{ ...G.inp, fontSize: '0.75rem' }}>
                      <option value="">{t('admin.ui.all_tiers')}</option>
                      <option value="S1">S1</option>
                      <option value="S2">S2</option>
                      <option value="S3">S3</option>
                    </select>
                    <select value={pacAgentFilter.kyc_status} onChange={e => setPacAgentFilter(f => ({ ...f, kyc_status: e.target.value }))} style={{ ...G.inp, fontSize: '0.75rem' }}>
                      <option value="">{t('admin.ui.all_kyc')}</option>
                      <option value="pending">{t('admin.ui.kyc_pending')}</option>
                      <option value="approved">{t('admin.ui.kyc_approved')}</option>
                      <option value="rejected">{t('admin.ui.kyc_rejected')}</option>
                      <option value="suspended">{t('admin.ui.kyc_suspended')}</option>
                    </select>
                    <select value={pacAgentFilter.eligible || ''} onChange={e => setPacAgentFilter(f => ({ ...f, eligible: e.target.value }))} style={{ ...G.inp, fontSize: '0.75rem' }}>
                      <option value="">{t('admin.ui.all')}</option>
                      <option value="1">🎯 {t('admin.ui.eligible_upgrade')}</option>
                    </select>
                    <button onClick={fetchPacAgents} style={G.btn}>{t('admin.ui.filter')}</button>
                  </div>
                </div>
                {pacAgents.length === 0 ? (
                  <div style={{ color: '#444', textAlign: 'center', padding: '2rem', fontSize: '0.85rem' }}>{t('admin.ui.no_pac_agents')}</div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr>
                          {[t('admin.ui.agent'), t('admin.ui.email'), t('admin.ui.tier'), t('admin.ui.kyc_status'), t('admin.ui.supervisees'), t('admin.tabs.missions'), t('admin.ui.pending_bonus'), t('admin.ui.action')].map(h => (
                            <th key={h} style={G.th}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {pacAgents.map(a => {
                          const kc = KYC_COLORS[a.kyc_status] || KYC_COLORS.pending
                          const tc = TIER_COLORS[a.pac_tier] || '#555'
                          return (
                            <tr key={a.id} style={{ borderBottom: '1px solid #1c1c1c' }}>
                              <td style={G.td}>
                                <div style={{ fontWeight: '600', color: '#eee' }}>{a.full_name || '—'}</div>
                                <div style={{ color: '#444', fontSize: '0.7rem' }}>PAC #{a.id}</div>
                              </td>
                              <td style={{ ...G.td, color: '#666', fontSize: '0.75rem' }}>{a.email}</td>
                              <td style={G.td}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                                  <span style={{ background: `${tc}22`, color: tc, fontWeight: '700', fontSize: '0.7rem', padding: '0.2rem 0.5rem', borderRadius: '4px' }}>
                                    {a.pac_tier}
                                  </span>
                                  {(a.eligible_for_s2 || a.eligible_for_s3) && (
                                    <span title={`${t('admin.ui.eligible')} ${a.eligible_for_s3 ? 'S3' : 'S2'}`} style={{ fontSize: '0.65rem', background: 'rgba(201,168,76,0.15)', color: '#C9A84C', padding: '0.1rem 0.4rem', borderRadius: '4px', fontWeight: '700', border: '1px solid rgba(201,168,76,0.3)' }}>
                                      🎯 {a.eligible_for_s3 ? 'S3' : 'S2'}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td style={G.td}>
                                <span style={{ background: kc.bg, color: kc.text, fontWeight: '700', fontSize: '0.7rem', padding: '0.2rem 0.5rem', borderRadius: '4px', textTransform: 'uppercase' }}>
                                  {a.kyc_status}
                                </span>
                              </td>
                              <td style={{ ...G.td, textAlign: 'center' }}>{a.active_supervisees ?? '—'}</td>
                              <td style={{ ...G.td, textAlign: 'center' }}>{a.missions_completed ?? '—'}</td>
                              <td style={{ ...G.td, color: '#C9A84C', fontWeight: '600' }}>
                                {a.pending_bonus_cents > 0 ? `$${(a.pending_bonus_cents / 100).toFixed(2)}` : '—'}
                              </td>
                              <td style={G.td}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                  <button
                                    onClick={() => { setPacAgentView(a.id); window.scrollTo?.({ top: 0, behavior: 'smooth' }) }}
                                    style={{ ...G.btn, padding: '0.25rem 0.75rem', fontSize: '0.7rem' }}
                                    data-testid={`admin-pac-360-${a.id}`}
                                  >
                                    {t('admin.net.open_agent')}
                                  </button>
                                  <button
                                    onClick={() => openKycModal(a)}
                                    style={{ ...G.btn, padding: '0.25rem 0.75rem', fontSize: '0.7rem' }}
                                  >
                                    {t('admin.ui.kyc_review')}
                                  </button>
                                  {(a.eligible_for_s2 || a.eligible_for_s3) && (
                                    <button
                                      disabled={!!upgradeApproving[a.id]}
                                      onClick={async () => {
                                        const targetTier = a.eligible_for_s3 ? 'S3' : 'S2'
                                        if (!window.confirm(t('admin.net.confirm_upgrade', { name: a.full_name || '—', tier: targetTier }))) return
                                        setUpgradeApproving(prev => ({ ...prev, [a.id]: true }))
                                        try {
                                          await api.patch(`/api/admin/pac/${a.user_id}/approve-upgrade`, { tier: targetTier })
                                          setPacAgents(prev => prev.map(ag => ag.id === a.id
                                            ? { ...ag, pac_tier: targetTier, eligible_for_s2: false, eligible_for_s3: false }
                                            : ag
                                          ))
                                        } catch (e) {
                                          alert(e.response?.data?.error || t('admin.ui.approve_error'))
                                        } finally {
                                          setUpgradeApproving(prev => ({ ...prev, [a.id]: false }))
                                        }
                                      }}
                                      style={{
                                        padding: '0.25rem 0.75rem', fontSize: '0.7rem', borderRadius: '6px',
                                        border: 'none', cursor: upgradeApproving[a.id] ? 'not-allowed' : 'pointer',
                                        background: 'linear-gradient(135deg,#C9A84C,#9A7B2E)',
                                        color: '#111', fontWeight: '700',
                                        opacity: upgradeApproving[a.id] ? 0.6 : 1,
                                      }}
                                    >
                                      {upgradeApproving[a.id] ? '…' : `✓ ${t('admin.ui.approve')} ${a.eligible_for_s3 ? 'S3' : 'S2'}`}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Supervision Requests */}
            {pacSubTab === 'supervision' && (
              <div style={G.card}>
                <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '1.25rem' }}>{t('admin.ui.pending_supervision')}</div>
                {pacSupervision.length === 0 ? (
                  <div style={{ color: '#444', textAlign: 'center', padding: '2rem', fontSize: '0.85rem' }}>{t('admin.ui.no_pending_requests')}</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {pacSupervision.map(req => (
                      <div key={req.id} style={{ background: '#141414', border: '1px solid #222', borderRadius: '10px', padding: '1rem 1.25rem', display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                        <div style={{ flex: 1, minWidth: '220px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem', flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: '700', color: '#eee' }}>{req.supervisor_name}</span>
                            <span style={{ background: `${TIER_COLORS[req.supervisor_tier_profile] || '#555'}22`, color: TIER_COLORS[req.supervisor_tier_profile] || '#555', fontSize: '0.65rem', fontWeight: '700', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>{req.supervisor_tier_profile}</span>
                            <span style={{ color: '#444', fontSize: '0.75rem' }}>→ {t('admin.ui.supervises')} →</span>
                            <span style={{ fontWeight: '700', color: '#eee' }}>{req.supervised_name}</span>
                            <span style={{ background: `${TIER_COLORS[req.supervised_tier] || '#555'}22`, color: TIER_COLORS[req.supervised_tier] || '#555', fontSize: '0.65rem', fontWeight: '700', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>{req.supervised_tier}</span>
                          </div>
                          <div style={{ color: '#555', fontSize: '0.7rem' }}>
                            {req.supervisor_email} → {req.supervised_email}
                          </div>
                          <div style={{ color: '#444', fontSize: '0.7rem', marginTop: '0.2rem' }}>
                            {t('admin.ui.requested')}: {new Date(req.requested_at).toLocaleDateString()}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                          <button
                            onClick={() => actionSupervision(req.id, 'approve')}
                            disabled={supActioning[req.id]}
                            style={{ ...G.btn, padding: '0.35rem 0.9rem' }}
                          >
                            {supActioning[req.id] ? '…' : '✓ ' + t('admin.ui.approve')}
                          </button>
                          <button
                            onClick={() => actionSupervision(req.id, 'reject')}
                            disabled={supActioning[req.id]}
                            style={{ ...G.outline, padding: '0.35rem 0.9rem', color: '#ff6b6b', border: '1px solid rgba(231,76,60,0.3)' }}
                          >
                            {supActioning[req.id] ? '…' : '✕ ' + t('admin.ui.reject')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Bonus Statements */}
            {pacSubTab === 'bonus' && (
              <div style={G.card}>
                <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '1.25rem' }}>{t('admin.ui.bonus_statements')}</div>
                {pacBonus.length === 0 ? (
                  <div style={{ color: '#444', textAlign: 'center', padding: '2rem', fontSize: '0.85rem' }}>{t('admin.ui.no_bonus')}</div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr>
                          {[t('admin.ui.agent'), t('admin.ui.period'), t('admin.ui.level'), t('admin.tabs.missions'), t('admin.ui.net_revenue'), t('admin.ui.rate'), t('admin.ui.completion'), t('admin.ui.multiplier'), t('admin.ui.final_bonus'), t('admin.ui.status'), t('admin.ui.actions')].map(h => (
                            <th key={h} style={G.th}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {pacBonus.map(b => {
                          const bc = BONUS_COLORS[b.status] || BONUS_COLORS.draft
                          return (
                            <tr key={b.id} style={{ borderBottom: '1px solid #1c1c1c' }}>
                              <td style={G.td}>
                                <div style={{ fontWeight: '600', color: '#eee', fontSize: '0.8rem' }}>{b.full_name || '—'}</div>
                                <span style={{ background: `${TIER_COLORS[b.pac_tier] || '#555'}22`, color: TIER_COLORS[b.pac_tier] || '#555', fontSize: '0.65rem', fontWeight: '700', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>{b.pac_tier}</span>
                              </td>
                              <td style={{ ...G.td, color: '#888', fontFamily: 'monospace', fontSize: '0.75rem' }}>{b.period_year}-{String(b.period_month).padStart(2,'0')}</td>
                              <td style={{ ...G.td, color: '#C9A84C', fontWeight: '700' }}>{b.bonus_level}</td>
                              <td style={{ ...G.td, textAlign: 'center' }}>{b.missions_count}</td>
                              <td style={{ ...G.td, color: '#C9A84C' }}>${(b.net_be_revenue_cents / 100).toFixed(2)}</td>
                              <td style={{ ...G.td, color: '#888' }}>{(b.bonus_rate * 100).toFixed(0)}%</td>
                              <td style={G.td}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                  <div style={{ flex: 1, height: '6px', background: '#111', borderRadius: '3px', minWidth: '60px' }}>
                                    <div style={{ height: '100%', borderRadius: '3px', width: `${b.task_completion_pct}%`, background: b.task_completion_pct >= 80 ? '#2ecc71' : b.task_completion_pct >= 70 ? '#f39c12' : '#e74c3c' }} />
                                  </div>
                                  <span style={{ fontSize: '0.7rem', color: '#888' }}>{b.task_completion_pct}%</span>
                                </div>
                              </td>
                              <td style={{ ...G.td, textAlign: 'center', color: b.bonus_multiplier === 1 ? '#2ecc71' : b.bonus_multiplier === 0.5 ? '#f39c12' : '#ff6b6b', fontWeight: '700' }}>
                                ×{b.bonus_multiplier}
                              </td>
                              <td style={{ ...G.td, color: '#C9A84C', fontWeight: '700' }}>
                                ${(b.final_bonus_cents / 100).toFixed(2)}
                              </td>
                              <td style={G.td}>
                                <span style={{ background: bc.bg, color: bc.text, fontWeight: '700', fontSize: '0.65rem', padding: '0.15rem 0.5rem', borderRadius: '4px', textTransform: 'uppercase' }}>
                                  {b.status}
                                </span>
                              </td>
                              <td style={G.td}>
                                <div style={{ display: 'flex', gap: '0.3rem' }}>
                                  {b.status === 'draft' && (
                                    <button onClick={() => actionBonus(b.id, 'validate')} disabled={bonusActioning[b.id]}
                                      style={{ ...G.btn, padding: '0.2rem 0.6rem', fontSize: '0.65rem' }}>
                                      {bonusActioning[b.id] ? '…' : t('admin.ui.validate')}
                                    </button>
                                  )}
                                  {b.status === 'validated' && (
                                    <button onClick={() => actionBonus(b.id, 'pay')} disabled={bonusActioning[b.id]}
                                      style={{ ...G.btn, padding: '0.2rem 0.6rem', fontSize: '0.65rem', background: 'linear-gradient(135deg,#2ecc71,#27ae60)', color: '#111' }}>
                                      {bonusActioning[b.id] ? '…' : '✓ ' + t('admin.ui.mark_paid')}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Disputes Tab ──────────────────────────────────────────────── */}
        {tab === 'disputes' && (
          <div style={G.card}>
            {/* Header + filter */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', gap: '1rem', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: '700', fontSize: '1rem' }}>
                {t('admin.ui.mission_disputes')}
                {disputePag.total != null && (
                  <span style={{ marginLeft: '0.6rem', background: '#1f1f1f', color: '#888', fontSize: '0.72rem', padding: '0.15rem 0.6rem', borderRadius: '999px' }}>
                    {disputePag.total}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                {[{ v: 'open', label: t('admin.ui.d_open') }, { v: 'under_review', label: t('admin.ui.d_under_review') }, { v: 'resolved', label: t('admin.ui.d_resolved') }, { v: '', label: t('admin.ui.all') }].map(({ v, label }) => (
                  <button key={v} onClick={() => { setDisputeFilter(v); fetchDisputes(1, v) }} style={{
                    padding: '0.35rem 0.85rem', borderRadius: '999px', border: 'none', cursor: 'pointer', fontSize: '0.78rem', fontWeight: '600',
                    background: disputeFilter === v ? 'linear-gradient(135deg,#C9A84C,#9A7B2E)' : '#1a1a1a',
                    color: disputeFilter === v ? '#111' : '#666',
                    outline: disputeFilter === v ? 'none' : '1px solid #222',
                  }}>{label}</button>
                ))}
              </div>
            </div>

            {disputes.length === 0 ? (
              <div style={{ color: '#444', textAlign: 'center', padding: '3rem', fontSize: '0.85rem' }}>
                {disputeFilter === 'open' ? t('admin.ui.no_open_disputes') + ' 🎉' : t('admin.ui.no_disputes')}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      {['#', t('admin.ui.mission'), t('admin.ui.company'), t('admin.ui.reason'), t('admin.ui.status'), t('admin.ui.opened'), t('admin.ui.resolved_by'), t('admin.ui.actions')].map(h => (
                        <th key={h} style={G.th}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {disputes.map(d => {
                      const statusColor = d.status === 'open' ? '#e74c3c' : d.status === 'under_review' ? '#f39c12' : '#2ecc71'
                      const resColor = d.resolution === 'upheld' ? '#e74c3c' : d.resolution === 'dismissed' ? '#888' : '#3498db'
                      return (
                        <tr key={d.id} style={{ borderBottom: '1px solid #1c1c1c' }}>
                          <td style={{ ...G.td, color: '#555', fontFamily: 'monospace', fontSize: '0.72rem' }}>#{d.id}</td>
                          <td style={G.td}>
                            <div style={{ fontWeight: '600', color: '#eee', fontSize: '0.82rem', maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {d.mission_title || `Mission #${d.mission_id}`}
                            </div>
                          </td>
                          <td style={G.td}>
                            <div style={{ color: '#ccc', fontSize: '0.8rem' }}>{d.company_name || '—'}</div>
                            <div style={{ color: '#555', fontSize: '0.7rem' }}>{d.company_email}</div>
                          </td>
                          <td style={{ ...G.td, maxWidth: '220px' }}>
                            <div style={{ color: '#aaa', fontSize: '0.78rem', whiteSpace: 'pre-wrap', lineClamp: 3, overflow: 'hidden' }}>
                              {d.reason?.slice(0, 120)}{d.reason?.length > 120 ? '…' : ''}
                            </div>
                          </td>
                          <td style={G.td}>
                            <span style={{ background: `${statusColor}22`, color: statusColor, padding: '0.2rem 0.55rem', borderRadius: '999px', fontSize: '0.7rem', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>
                              {d.status.replace('_', ' ')}
                            </span>
                            {d.resolution && (
                              <div style={{ marginTop: '0.25rem' }}>
                                <span style={{ background: `${resColor}22`, color: resColor, padding: '0.15rem 0.45rem', borderRadius: '999px', fontSize: '0.65rem', fontWeight: '700', textTransform: 'uppercase' }}>
                                  {d.resolution.replace('_', ' ')}
                                </span>
                              </div>
                            )}
                          </td>
                          <td style={{ ...G.td, color: '#555', fontSize: '0.72rem', whiteSpace: 'nowrap' }}>
                            {new Date(d.created_at).toLocaleDateString()}
                          </td>
                          <td style={G.td}>
                            {d.resolver_email
                              ? <div style={{ color: '#888', fontSize: '0.72rem' }}>{d.resolver_email}</div>
                              : <span style={{ color: '#333' }}>—</span>}
                          </td>
                          <td style={G.td}>
                            {d.status !== 'resolved' ? (
                              <button
                                onClick={() => { setResolveModal(d); setResolveForm({ resolution: 'upheld', resolution_note: '' }) }}
                                style={{ ...G.btn, padding: '0.35rem 0.9rem', fontSize: '0.75rem' }}
                              >
                                {t('admin.ui.resolve')}
                              </button>
                            ) : (
                              <span style={{ color: '#333', fontSize: '0.72rem' }}>{t('admin.ui.done')}</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <PaginationBar pag={disputePag} onPage={p => fetchDisputes(p, disputeFilter)} G={G} />
              </div>
            )}
          </div>
        )}

        {/* ── Audit Log Tab ─────────────────────────────────────────────── */}
        {tab === 'audit' && (
          <div style={G.card}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', gap: '1rem', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: '700', fontSize: '1rem' }}>{t('admin.tabs.audit')}</div>
              <form onSubmit={e => { e.preventDefault(); fetchAuditLog(1, auditQ) }} style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  value={auditQ}
                  onChange={e => setAuditQ(e.target.value)}
                  placeholder={t('admin.ui.audit_search_ph')}
                  style={{ ...G.inp, minWidth: '220px' }}
                />
                <button type="submit" style={G.btn}>{t('admin.ui.search')}</button>
                {auditQ && <button type="button" onClick={() => { setAuditQ(''); fetchAuditLog(1, '') }} style={G.outline}>{t('admin.ui.clear')}</button>}
              </form>
            </div>

            {auditLog.length === 0 ? (
              <div style={{ color: '#444', fontSize: '0.85rem', textAlign: 'center', padding: '2rem' }}>{t('admin.ui.no_audit')}</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      {['ID', t('admin.ui.action'), t('admin.ui.resource'), t('admin.ui.user'), t('admin.ui.ip_address'), t('admin.ui.timestamp')].map(h => (
                        <th key={h} style={G.th}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {auditLog.map(entry => (
                      <tr key={entry.id} style={{ borderBottom: '1px solid #1c1c1c' }}>
                        <td style={{ ...G.td, color: '#444', fontSize: '0.7rem' }}>#{entry.id}</td>
                        <td style={G.td}>
                          <span style={{
                            padding: '0.2rem 0.5rem', borderRadius: '4px', fontSize: '0.72rem', fontWeight: '600', fontFamily: 'monospace',
                            background: entry.action.includes('delete') || entry.action.includes('suspend') ? 'rgba(231,76,60,0.12)' :
                                        entry.action.includes('login') || entry.action.includes('register') ? 'rgba(74,144,226,0.12)' :
                                        'rgba(201,168,76,0.10)',
                            color: entry.action.includes('delete') || entry.action.includes('suspend') ? '#ff6b6b' :
                                   entry.action.includes('login') || entry.action.includes('register') ? '#4a90e2' :
                                   '#C9A84C',
                          }}>{entry.action}</span>
                        </td>
                        <td style={{ ...G.td, color: '#888', fontFamily: 'monospace', fontSize: '0.75rem' }}>{entry.resource || '—'}</td>
                        <td style={G.td}>
                          {entry.user_email ? (
                            <div>
                              <div style={{ color: '#ccc', fontSize: '0.8rem' }}>{entry.user_name || entry.user_email}</div>
                              <div style={{ color: '#555', fontSize: '0.7rem' }}>{entry.user_email}</div>
                            </div>
                          ) : <span style={{ color: '#444' }}>{t('admin.ui.anonymous')}</span>}
                        </td>
                        <td style={{ ...G.td, fontFamily: 'monospace', fontSize: '0.72rem', color: '#555' }}>{entry.ip_address || '—'}</td>
                        <td style={{ ...G.td, color: '#555', fontSize: '0.72rem', whiteSpace: 'nowrap' }}>
                          {new Date(entry.created_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationBar pag={pagination.audit} onPage={p => fetchAuditLog(p, auditQ)} G={G} />
          </div>
        )}

        {/* ── Fraud Alerts ─────────────────────────────────────────────────── */}
        {tab === 'fraud' && (
          <div style={G.card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ fontWeight: '700', fontSize: '1rem' }}>{t('admin.fraud.title')}</div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {['open', 'resolved'].map(f => (
                  <button
                    key={f}
                    onClick={() => { setFraudFilter(f); fetchFraudAlerts(1, f) }}
                    style={{
                      padding: '0.4rem 0.9rem', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '0.8rem',
                      background: fraudFilter === f ? 'linear-gradient(135deg,#C9A84C,#9A7B2E)' : '#1f1f1f',
                      color: fraudFilter === f ? '#111' : '#888', fontWeight: fraudFilter === f ? '700' : '400',
                    }}
                  >
                    {f === 'open' ? t('admin.fraud.filter_open') : t('admin.fraud.filter_resolved')}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={G.th}>ID</th>
                    <th style={G.th}>{t('admin.fraud.col_user')}</th>
                    <th style={G.th}>{t('admin.fraud.col_rule')}</th>
                    <th style={G.th}>{t('admin.fraud.col_severity')}</th>
                    <th style={G.th}>{t('admin.fraud.col_date')}</th>
                    <th style={G.th}></th>
                  </tr>
                </thead>
                <tbody>
                  {fraudAlerts.length === 0 && (
                    <tr><td colSpan={6} style={{ ...G.td, textAlign: 'center', color: '#444', padding: '2rem' }}>{t('admin.fraud.no_alerts')}</td></tr>
                  )}
                  {fraudAlerts.map(alert => {
                    const sevColor = alert.severity === 'high' ? '#ff6b6b' : alert.severity === 'medium' ? '#f39c12' : '#888'
                    return (
                      <tr key={alert.id}>
                        <td style={{ ...G.td, color: '#555', fontSize: '0.72rem' }}>{alert.id}</td>
                        <td style={G.td}>
                          <div style={{ fontSize: '0.8rem' }}>{alert.user_name || '—'}</div>
                          <div style={{ fontSize: '0.7rem', color: '#555' }}>{alert.user_email || `uid:${alert.user_id}`}</div>
                        </td>
                        <td style={{ ...G.td, fontFamily: 'monospace', fontSize: '0.75rem' }}>{alert.rule}</td>
                        <td style={{ ...G.td }}>
                          <span style={{ background: sevColor + '22', color: sevColor, padding: '0.2rem 0.5rem', borderRadius: '4px', fontSize: '0.72rem', fontWeight: '600', textTransform: 'uppercase' }}>
                            {alert.severity}
                          </span>
                        </td>
                        <td style={{ ...G.td, color: '#555', fontSize: '0.72rem', whiteSpace: 'nowrap' }}>
                          {new Date(alert.created_at).toLocaleString()}
                        </td>
                        <td style={G.td}>
                          {alert.resolved ? (
                            <span style={{ color: '#27ae60', fontSize: '0.75rem', fontWeight: '600' }}>✓ {t('admin.fraud.resolved_badge')}</span>
                          ) : (
                            <button
                              onClick={() => resolveFraudAlert(alert.id)}
                              disabled={fraudResolving[alert.id]}
                              style={{ ...G.outline, padding: '0.3rem 0.7rem', fontSize: '0.75rem' }}
                            >
                              {fraudResolving[alert.id] ? t('admin.fraud.resolving') : t('admin.fraud.resolve_btn')}
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBar pag={fraudPag} onPage={p => fetchFraudAlerts(p, fraudFilter)} G={G} />
          </div>
        )}
      </main>

      {/* ── Resolve Dispute Modal ─────────────────────────────────────── */}
      {resolveModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#1a1a1a', border: '1px solid #333', borderRadius: '12px', padding: '2rem', maxWidth: '480px', width: '100%' }}>
            <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '0.3rem', color: '#C9A84C' }}>{t('admin.ui.resolve_dispute')} #{resolveModal.id}</div>
            <div style={{ color: '#888', fontSize: '0.82rem', marginBottom: '1.5rem' }}>
              {resolveModal.mission_title} · <span style={{ color: '#ccc' }}>{resolveModal.company_name}</span>
            </div>

            {/* Resolution choice */}
            <div style={{ marginBottom: '1.25rem' }}>
              <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.5rem' }}>{t('admin.ui.decision')}</div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {[
                  { v: 'upheld',       label: t('admin.ui.upheld'), color: '#e74c3c', hint: t('admin.ui.upheld_hint') },
                  { v: 'dismissed',    label: t('admin.ui.dismissed'), color: '#888',    hint: t('admin.ui.dismissed_hint') },
                  { v: 'second_audit', label: t('admin.ui.second_audit'), color: '#3498db', hint: t('admin.ui.second_audit_hint') },
                ].map(({ v, label, color, hint }) => (
                  <button key={v} onClick={() => setResolveForm(f => ({ ...f, resolution: v }))} title={hint} style={{
                    flex: 1, padding: '0.55rem 0.5rem', borderRadius: '8px', border: 'none', cursor: 'pointer',
                    fontWeight: '700', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em',
                    background: resolveForm.resolution === v ? `${color}22` : '#111',
                    color: resolveForm.resolution === v ? color : '#444',
                    outline: resolveForm.resolution === v ? `1px solid ${color}` : '1px solid #222',
                    transition: 'all 0.15s',
                  }}>{label}</button>
                ))}
              </div>
            </div>

            {/* Note */}
            <div style={{ marginBottom: '1.5rem' }}>
              <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{t('admin.ui.resolution_note')} <span style={{ color: '#333', fontWeight: '400', textTransform: 'none' }}>({t('admin.ui.optional')})</span></div>
              <textarea
                value={resolveForm.resolution_note}
                onChange={e => setResolveForm(f => ({ ...f, resolution_note: e.target.value }))}
                placeholder={t('admin.ui.ph_decision')}
                rows={3}
                style={{ ...G.inp, width: '100%', resize: 'vertical', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button onClick={() => setResolveModal(null)} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
              <button onClick={resolveDispute} disabled={resolveSaving} style={{ ...G.btn, padding: '0.5rem 1.4rem' }}>
                {resolveSaving ? '…' : t('admin.ui.confirm_resolution')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── KYC Review Modal ───────────────────────────────────────────── */}
      {kycModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#1a1a1a', border: '1px solid #333', borderRadius: '12px', padding: '2rem', maxWidth: '460px', width: '100%' }}>
            <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '0.25rem', color: '#C9A84C' }}>{t('admin.ui.pac_kyc_review')}</div>
            <div style={{ color: '#888', fontSize: '0.85rem', marginBottom: '1.5rem' }}>
              {kycModal.full_name} · <span style={{ color: TIER_COLORS[kycModal.pac_tier] || '#888' }}>{kycModal.pac_tier}</span> · {kycModal.email}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{t('admin.ui.kyc_decision')}</div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  {['approved', 'rejected', 'suspended'].map(s => (
                    <button key={s} onClick={() => setKycForm(f => ({ ...f, kyc_status: s }))} style={{
                      flex: 1, padding: '0.5rem', borderRadius: '6px', border: 'none', cursor: 'pointer', fontWeight: '700', fontSize: '0.75rem', textTransform: 'uppercase',
                      background: kycForm.kyc_status === s ? (s === 'approved' ? 'rgba(46,204,113,0.2)' : s === 'rejected' ? 'rgba(231,76,60,0.2)' : 'rgba(160,160,160,0.15)') : '#111',
                      color: kycForm.kyc_status === s ? (s === 'approved' ? '#2ecc71' : s === 'rejected' ? '#ff6b6b' : '#888') : '#444',
                      outline: kycForm.kyc_status === s ? `1px solid ${s === 'approved' ? '#2ecc71' : s === 'rejected' ? '#e74c3c' : '#555'}` : '1px solid #222',
                    }}>{{ approved: t('admin.ui.kyc_approved'), rejected: t('admin.ui.kyc_rejected'), suspended: t('admin.ui.kyc_suspended') }[s]}</button>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{t('admin.ui.tier_override')}</div>
                <select value={kycForm.pac_tier} onChange={e => setKycForm(f => ({ ...f, pac_tier: e.target.value }))} style={{ ...G.inp, width: '100%' }}>
                  <option value="">{t('admin.ui.keep_current')} ({kycModal.pac_tier})</option>
                  <option value="S1">S1 Associate</option>
                  <option value="S2">S2 Certified</option>
                  <option value="S3">S3 Senior</option>
                </select>
              </div>

              <div>
                <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>{t('admin.ui.notes_to_agent')}</div>
                <textarea
                  rows={3}
                  value={kycForm.notes}
                  onChange={e => setKycForm(f => ({ ...f, notes: e.target.value }))}
                  placeholder={t('admin.ui.ph_notes')}
                  style={{ ...G.inp, width: '100%', resize: 'vertical', boxSizing: 'border-box' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1.5rem' }}>
              <button onClick={() => setKycModal(null)} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
              <button onClick={submitKyc} disabled={kycSaving} style={{ ...G.btn, padding: '0.5rem 1.25rem' }}>
                {kycSaving ? '…' : t('admin.ui.submit_decision')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Mission Score Modal ─────────────────────────────────────────── */}
      {missionScoreModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#1a1a1a', border: '1px solid #333', borderRadius: '12px', padding: '2rem', maxWidth: '440px', width: '100%' }}>
            <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '0.25rem', color: '#e056fd' }}>{t('admin.ui.score_mission')} #{missionScoreModal.id}</div>
            <div style={{ color: '#888', fontSize: '0.85rem', marginBottom: '1.5rem' }}>
              {missionScoreModal.company_name} · PAC: {missionScoreModal.pac_name}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.5rem' }}>{t('admin.ui.admin_score')}</div>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  {[1,2,3,4,5].map(n => (
                    <button key={n} onClick={() => setMissionScoreForm(f => ({ ...f, admin_score: n }))} style={{
                      flex: 1, padding: '0.6rem', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '1.1rem',
                      background: missionScoreForm.admin_score >= n ? 'rgba(201,168,76,0.2)' : '#111',
                      color: missionScoreForm.admin_score >= n ? '#C9A84C' : '#333',
                      outline: missionScoreForm.admin_score >= n ? '1px solid rgba(201,168,76,0.4)' : '1px solid #1f1f1f',
                    }}>★</button>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ color: '#555', fontSize: '0.72rem', fontWeight: '700', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.4rem' }}>Stripe Invoice ID ({t('admin.ui.optional')})</div>
                <input
                  value={missionScoreForm.stripe_invoice_id}
                  onChange={e => setMissionScoreForm(f => ({ ...f, stripe_invoice_id: e.target.value }))}
                  placeholder="in_xxx…"
                  style={{ ...G.inp, width: '100%', boxSizing: 'border-box' }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer', padding: '0.75rem', background: '#111', borderRadius: '8px', border: '1px solid #1f1f1f' }}>
                <input
                  type="checkbox"
                  checked={missionScoreForm.payment_confirmed}
                  onChange={e => setMissionScoreForm(f => ({ ...f, payment_confirmed: e.target.checked }))}
                  style={{ width: '16px', height: '16px', accentColor: '#2ecc71', cursor: 'pointer' }}
                />
                <div>
                  <div style={{ fontWeight: '600', color: '#eee', fontSize: '0.85rem' }}>{t('admin.ui.confirm_client_payment')}</div>
                  <div style={{ color: '#555', fontSize: '0.72rem' }}>{t('admin.ui.confirm_payment_hint')}</div>
                </div>
              </label>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1.5rem' }}>
              <button onClick={() => setMissionScoreModal(null)} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
              <button onClick={submitMissionScore} disabled={missionScoreSaving} style={{ ...G.btn, padding: '0.5rem 1.25rem' }}>
                {missionScoreSaving ? '…' : t('admin.ui.save_score')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Professional-domain exception modal ─────────────────────────── */}
      {domainModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#1a1a1a', border: '1px solid #333', borderRadius: '12px', padding: '2rem', maxWidth: '460px', width: '100%' }}>
            <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '0.5rem', color: '#C9A84C' }}>{t('admin.companies.domain_override_title')}</div>
            <div style={{ color: '#888', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
              {t('admin.companies.domain_override_body')} <strong style={{ color: '#eee' }}>{domainModal.companyName}</strong>
            </div>
            {domainError && <div style={{ color: '#ff6b6b', fontSize: '0.8rem', marginBottom: '0.75rem' }}>{domainError}</div>}
            <textarea
              data-testid="domain-override-reason"
              placeholder={t('admin.companies.domain_override_placeholder')}
              value={domainReason}
              onChange={e => setDomainReason(e.target.value)}
              rows={3}
              style={{ ...G.inp, width: '100%', resize: 'vertical', marginBottom: '1.25rem', boxSizing: 'border-box' }}
            />
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button onClick={() => setDomainModal(null)} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
              <button
                data-testid="domain-override-save"
                onClick={() => saveDomainOverride(domainModal.companyId, domainReason.trim())}
                disabled={domainSaving || domainReason.trim().length < 10}
                style={{ ...G.btn, padding: '0.5rem 1rem' }}
              >
                {domainSaving ? '…' : t('admin.companies.domain_override_save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Suspend confirmation modal ──────────────────────────────────── */}
      {suspendModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}>
          <div style={{ background: '#1a1a1a', border: '1px solid #333', borderRadius: '12px', padding: '2rem', maxWidth: '420px', width: '100%' }}>
            <div style={{ fontWeight: '700', fontSize: '1rem', marginBottom: '0.5rem', color: '#ff6b6b' }}>{t('admin.companies.suspend_title')}</div>
            <div style={{ color: '#888', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
              {t('admin.companies.suspend_confirm')} <strong style={{ color: '#eee' }}>{suspendModal.companyName}</strong>
            </div>
            <textarea
              placeholder={t('admin.companies.suspend_reason_placeholder')}
              value={suspendReason}
              onChange={e => setSuspendReason(e.target.value)}
              rows={3}
              style={{ ...G.inp, width: '100%', resize: 'vertical', marginBottom: '1.25rem', boxSizing: 'border-box' }}
            />
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button onClick={() => setSuspendModal(null)} style={{ ...G.outline, padding: '0.5rem 1rem' }}>{t('admin.cancel')}</button>
              <button
                onClick={() => toggleSuspend(suspendModal.companyId, false, suspendReason)}
                disabled={suspending[suspendModal.companyId]}
                style={{ ...G.btn, padding: '0.5rem 1rem', background: 'linear-gradient(135deg,#e74c3c,#c0392b)', color: '#fff' }}
              >
                {suspending[suspendModal.companyId] ? '…' : t('admin.companies.confirm_suspend')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function PaginationBar({ pag, onPage }) {
  if (!pag || pag.pages <= 1) return null
  return (
    <div style={{ display: 'flex', justifyContent: 'center', gap: '0.4rem', marginTop: '1rem', flexWrap: 'wrap' }}>
      {Array.from({ length: pag.pages }, (_, i) => i + 1).map(pg => (
        <button key={pg} onClick={() => onPage(pg)} style={{
          padding: '0.4rem 0.8rem', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '0.8rem',
          background: pg === pag.page ? 'linear-gradient(135deg,#C9A84C,#9A7B2E)' : '#1f1f1f',
          color: pg === pag.page ? '#111' : '#888', fontWeight: pg === pag.page ? '700' : '400',
        }}>{pg}</button>
      ))}
    </div>
  )
}
