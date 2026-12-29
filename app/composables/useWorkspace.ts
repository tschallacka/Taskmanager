// The open workspace decides whose goals, portfolios, customers and team page show, and where a new project goes. It
// decides nothing about boards: every board a person may open is in the list and opens from anywhere.
export function useWorkspace() {
  const { activeTeamId, setActiveTeam } = useTeams()
  const { refresh: refreshCustomers } = useCustomers()

  /** Makes the team (or the personal workspace, null) the open one. Nothing happens when it already is. */
  async function switchWorkspace(teamId: string | null) {
    if (teamId === activeTeamId.value) return
    await setActiveTeam(teamId)
    // Customers exist only in a team: the personal workspace answers 403, which changes nothing here.
    await refreshCustomers().catch(() => {})
  }

  return { switchWorkspace }
}
