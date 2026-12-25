// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
//! Decides which sessions of an application are recorded together.

use std::collections::{BTreeMap, HashSet};

use crate::processes::Processes;
use crate::worker::Trouble;

/// What is known about a session without touching its controls.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Seat {
    /// Windows keeps the volume under this name between launches of the application. Copies of one
    /// application share it.
    pub key: String,
    pub pid: u32,
    /// Several processes play through this session; `pid` is only the first of them.
    pub shared: bool,
    pub device: String,
    /// Playing right now, silence included.
    pub active: bool,
}

impl Seat {
    /// The process whose recording has all of this session in it.
    pub fn source(&self, processes: &Processes) -> u32 {
        if self.shared { processes.topmost(self.pid, |_| true) } else { self.pid }
    }

    pub fn same_as(&self, other: &Seat) -> bool {
        self.pid == other.pid && self.key == other.key
    }
}

/// One recording: a process with everything it has started, played back on one output.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Place {
    pub root: u32,
    pub device: String,
}

pub(crate) struct Group {
    pub place: Place,
    /// Positions in the list of seats.
    pub members: Vec<usize>,
    /// Why this group cannot be processed while it plays.
    pub trouble: Option<Trouble>,
}

pub(crate) fn groups(app: &str, seats: &[Seat], processes: &Processes) -> Vec<Group> {
    let mine = |seat: &&Seat| processes.name(seat.pid) == Some(app);
    // Recording starts from the process that plays, not from the main one: Chrome's main process has
    // also started every program the user opened from Chrome.
    let owners: HashSet<u32> = seats.iter().filter(mine).map(|seat| seat.source(processes)).collect();
    let mut found: BTreeMap<Place, Vec<usize>> = BTreeMap::new();
    for (i, seat) in seats.iter().enumerate().filter(|(_, seat)| mine(seat)) {
        let root = processes.topmost(seat.pid, |pid| owners.contains(&pid));
        found.entry(Place { root, device: seat.device.clone() }).or_default().push(i);
    }
    let trouble = |place: &Place| {
        let playing = |(other, members): (&Place, &Vec<usize>)| other.root == place.root && members.iter().any(|i| seats[*i].active);
        if found.iter().filter(|entry| playing(*entry)).count() > 1 {
            return Some(Trouble::TwoOutputs);
        }
        let own = |i: usize| found.iter().any(|(other, members)| other.root == place.root && members.contains(&i));
        let stranger = seats.iter().enumerate().find(|(i, s)| s.active && !own(*i) && processes.inside(s.pid, place.root));
        stranger.map(|(_, s)| Trouble::Mixed(processes.name(s.pid).unwrap_or_default().into()))
    };
    let troubles: Vec<_> = found.keys().map(trouble).collect();
    found.into_iter().zip(troubles).map(|((place, members), trouble)| Group { place, members, trouble }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Far above any real process number, so that nothing about a real process is mixed in.
    const N: u32 = 4_000_000_000;

    fn seat(pid: u32, device: &str, active: bool) -> Seat {
        Seat { key: format!("{device}|x"), pid: N + pid, shared: false, device: device.into(), active }
    }

    /// (root, device, members, trouble) for each group.
    fn check(seats: &[Seat], expected: &[(u32, &str, &[usize], Option<Trouble>)]) {
        let rows = [(1, 0, "explorer.exe"), (10, 1, "a.exe"), (11, 10, "a.exe"), (12, 10, "a.exe"), (13, 11, "a.exe"), (20, 1, "a.exe"), (30, 10, "b.exe"), (31, 30, "a.exe"), (32, 11, "b.exe")];
        let processes = Processes::table(rows.map(|(pid, parent, name)| (N + pid, N + parent, name)));
        let found: Vec<_> = groups("a.exe", seats, &processes).into_iter().map(|g| (g.place.root - N, g.place.device, g.members, g.trouble)).collect();
        let expected: Vec<_> = expected.iter().map(|(root, device, members, trouble)| (*root, device.to_string(), members.to_vec(), trouble.clone())).collect();
        assert_eq!(found, expected);
    }

    #[test]
    fn records_the_process_that_plays_and_not_what_its_parent_has_started() {
        // A browser (10) plays from a helper (12) and has opened a video player (30).
        check(&[seat(12, "out", true), seat(30, "out", true)], &[(12, "out", &[0], None)]);
        check(&[seat(30, "out", true)], &[]);
        check(&[], &[]);
    }

    #[test]
    fn copies_are_separate_and_a_parent_covers_its_children() {
        check(&[seat(20, "out", true), seat(11, "out", true)], &[(11, "out", &[1], None), (20, "out", &[0], None)]);
        check(&[seat(13, "out", true), seat(10, "out", false), seat(12, "out", true)], &[(10, "out", &[0, 1, 2], None)]);
    }

    #[test]
    fn a_session_shared_by_processes_is_recorded_from_the_main_one() {
        let shared = Seat { shared: true, ..seat(12, "out", true) };
        check(&[shared, seat(13, "out", true)], &[(10, "out", &[0, 1], None)]);
    }

    #[test]
    fn sounds_that_cannot_be_told_apart_are_left_alone() {
        let mixed = || Some(Trouble::Mixed("b.exe".into()));
        check(&[seat(11, "out", true), seat(32, "out", true)], &[(11, "out", &[0], mixed())]);
        check(&[seat(11, "out", true), seat(32, "other", true)], &[(11, "out", &[0], mixed())]);
        check(&[seat(11, "out", true), seat(32, "out", false)], &[(11, "out", &[0], None)]);
        // The same name, but started by another program in between.
        check(&[seat(10, "out", true), seat(31, "out", true)], &[(10, "out", &[0], Some(Trouble::Mixed("a.exe".into()))), (31, "out", &[1], None)]);

        let two = || Some(Trouble::TwoOutputs);
        check(&[seat(10, "in", true), seat(10, "out", true)], &[(10, "in", &[0], two()), (10, "out", &[1], two())]);
        check(&[seat(10, "in", false), seat(10, "out", true)], &[(10, "in", &[0], None), (10, "out", &[1], None)]);
    }
}
