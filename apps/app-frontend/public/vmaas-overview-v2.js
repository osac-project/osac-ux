/* OSAC-55 exploration. The existing 0.4–0.6 screens do not execute this module. */
(() => {
  const enabled = new URLSearchParams(location.search).get('version') === 'overview-v2';
  if (!enabled) return;
  document.body.dataset.vmOverviewV2 = '';

  const collapsedCards = new Map();
  // Keep the overview focused on the two most useful summaries on first load.
  // Other cards remain available, but do not force a long page on users.
  const defaultExpandedCards = new Set(['details', 'access']);
  const selectedTabs = new Map();
  const snapshotFilters = new Map();
  const snapshotListStates = new Map();
  let snapshotPopoverTrigger = null;
  let snapshotVmName = null;
  let snapshotTrigger = null;
  let cardMenuTrigger = null;
  let snapshotEligibilityTimer = null;
  let snapshotAvailabilityDemoTimer = null;
  let snapshotAvailabilityRestore = null;
  let requestRejectedOnce = false;
  const SNAPSHOT_DEMO_SCENARIOS = {
    success: 'Successful creation',
    'request-rejected': 'Couldn’t start',
    'creation-failed': 'Failed during creation',
    unavailable: 'VM becomes unavailable',
    'config-only': 'Configuration only',
    'partial-disks': 'Unsupported user disk',
    'no-agent': 'Guest agent unavailable',
    'restore-failed': 'Restore fails',
    'list-loading': 'Loading snapshots',
    'list-failed': 'Couldn’t load snapshots',
    'delete-failed': 'Couldn’t delete once',
    'delete-unavailable': 'Deletion no longer allowed',
    'unknown-coverage': 'Disk information unavailable',
  };
  const snapshotScenario = () => {
    const value = new URLSearchParams(location.search).get('snapshotDemo');
    return Object.hasOwn(SNAPSHOT_DEMO_SCENARIOS, value) ? value : 'success';
  };
  const escape = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
    );
  const icon = (name, className = 'vm-v2-icon') =>
    `<img class="${className}" src="assets/overview-v2/${name}.svg" alt="" />`;
  const selectUtilities = document
    .getElementById('version-select')
    .parentElement.querySelector('.pf-v6-c-form-control__utilities').outerHTML;
  const button = (label, callback, className = 'pf-v6-c-button pf-m-secondary pf-m-small') => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = label;
    element.addEventListener('click', callback);
    return element;
  };
  const snapshotCanManage = (vm) =>
    typeof vm.canManage === 'boolean' ? vm.canManage : !!getActiveRole().canEditConfig;
  const snapshotBusyReason = (vm) => {
    const current = VMS.find((item) => item.name === vm.name) || vm;
    return current._snapshotRestorePending
      ? 'Wait for snapshot restoration to finish'
      : current._snapshotCreatePending
        ? 'Wait for snapshot creation to finish'
        : '';
  };
  window.vmSnapshotManagementBusyReason = (name) => {
    const vm = VMS.find((item) => item.name === name);
    return vm ? snapshotBusyReason(vm) : '';
  };
  const snapshotListState = (vm) => {
    const scenario = snapshotScenario();
    if (!['list-loading', 'list-failed'].includes(scenario)) return 'ready';
    const key = `${vm.name}:${scenario}`;
    if (!snapshotListStates.has(key)) {
      snapshotListStates.set(key, scenario === 'list-failed' ? 'failed' : 'loading');
      if (scenario === 'list-loading')
        setTimeout(() => {
          snapshotListStates.set(key, 'ready');
          if (state.selectedVmName === vm.name) renderVmDetail();
        }, 4000);
    }
    return snapshotListStates.get(key);
  };
  const snapshotGuestAgentMissing = (vm) =>
    vm.guestAgentConnected === false || snapshotScenario() === 'no-agent';
  const snapshotRunningNotice = (vm) =>
    vm.status === 'running'
      ? `<div class="pf-v6-c-alert pf-m-info pf-m-inline" role="status"><div class="pf-v6-c-alert__icon"><i class="fa-solid fa-circle-info" aria-hidden="true"></i></div><h3 class="pf-v6-c-alert__title">Taking a snapshot of a running VM.</h3>${snapshotGuestAgentMissing(vm) ? '<div class="pf-v6-c-alert__description">The guest agent is unavailable, so recent changes that haven’t been saved to disk might not be included in this snapshot.</div>' : ''}</div>`
      : '';
  const snapshotAllowed = (vm) =>
    snapshotCanManage(vm) &&
    snapshotListState(vm) === 'ready' &&
    !snapshotBusyReason(vm) &&
    vm.status !== 'deleting' &&
    !['starting', 'stopping', 'restarting'].includes(vm.status) &&
    !isPowerOperationBusy(vm);
  const snapshotDisabledReason = (vm) =>
    !snapshotCanManage(vm)
      ? 'You do not have permission to take snapshots'
      : snapshotListState(vm) !== 'ready'
        ? 'Load snapshots before creating another snapshot'
        : snapshotBusyReason(vm)
          ? snapshotBusyReason(vm)
          : vm.status === 'deleting'
            ? 'Snapshots are unavailable while the VM is being deleted'
            : 'Wait for the current power operation to finish';
  const dateLabel = (timestamp) =>
    new Date(timestamp).toLocaleString('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Europe/Zurich',
    });

  const card = (vm, key, title, nodes, action) => {
    const section = document.createElement('section');
    section.className = 'pf-v6-c-card vm-v2-card';
    section.dataset.vmV2Card = key;
    section.setAttribute('aria-labelledby', `vm-v2-${key}-title`);
    const collapsedKey = `${vm.name}:${key}`;
    const expanded = collapsedCards.has(collapsedKey)
      ? !collapsedCards.get(collapsedKey)
      : defaultExpandedCards.has(key);
    section.innerHTML = `<div class="pf-v6-c-card__header"><h3 class="vm-v2-card__title" id="vm-v2-${key}-title"><button type="button" class="pf-v6-c-button pf-m-plain vm-v2-card__toggle" aria-expanded="${expanded}" aria-controls="vm-v2-${key}-body">${icon('caret', 'vm-v2-caret')}<span>${title}</span></button></h3><div class="vm-v2-card__actions"></div></div><div class="pf-v6-c-card__body" id="vm-v2-${key}-body" ${expanded ? '' : 'hidden'}></div>`;
    const content = section.querySelector('.pf-v6-c-card__body');
    nodes.forEach((node) => {
      if (node) content.append(node);
    });
    if (action) section.querySelector('.vm-v2-card__actions').append(action);
    section.querySelector('.vm-v2-card__toggle').addEventListener('click', (event) => {
      const open = event.currentTarget.getAttribute('aria-expanded') !== 'true';
      event.currentTarget.setAttribute('aria-expanded', String(open));
      content.hidden = !open;
      collapsedCards.set(collapsedKey, !open);
    });
    return section;
  };

  const closeCardMenu = () => {
    document.getElementById('vm-v2-card-menu')?.remove();
    cardMenuTrigger?.setAttribute('aria-expanded', 'false');
    cardMenuTrigger = null;
  };
  const showCardMenu = (trigger, actions) => {
    const wasOpen = cardMenuTrigger === trigger;
    closeCardMenu();
    if (wasOpen) return;
    cardMenuTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    const menu = document.createElement('div');
    menu.id = 'vm-v2-card-menu';
    menu.className = 'pf-v6-c-menu vm-v2-menu';
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label'));
    menu.innerHTML =
      '<div class="pf-v6-c-menu__content"><ul class="pf-v6-c-menu__list" role="menu"></ul></div>';
    actions.forEach((action) => {
      const row = document.createElement('li');
      row.className = 'pf-v6-c-menu__list-item';
      row.setAttribute('role', 'none');
      const item = button(
        action.label,
        () => {
          if (action.disabled) return;
          if (action.children) {
            menu.querySelector('.vm-v2-submenu')?.remove();
            const submenu = document.createElement('div');
            submenu.className = 'pf-v6-c-menu vm-v2-submenu';
            submenu.setAttribute('role', 'menu');
            submenu.setAttribute('aria-label', 'Control');
            action.children.forEach((child) => {
              const childButton = button(
                child.label,
                () => {
                  closeCardMenu();
                  child.run();
                },
                'pf-v6-c-menu__item',
              );
              childButton.setAttribute('role', 'menuitem');
              childButton.disabled = !!child.disabled;
              if (child.reason) childButton.title = child.reason;
              submenu.append(childButton);
            });
            row.append(submenu);
            if (submenu.getBoundingClientRect().right > innerWidth - 8)
              submenu.classList.add('pf-m-left');
            item.setAttribute('aria-expanded', 'true');
            submenu.hidden = false;
            submenu.querySelector('button:not(:disabled)')?.focus();
            return;
          }
          closeCardMenu();
          action.run();
        },
        'pf-v6-c-menu__item',
      );
      item.setAttribute('role', 'menuitem');
      item.innerHTML = `<span class="pf-v6-c-menu__item-main"><span class="pf-v6-c-menu__item-text">${escape(action.label)}</span>${action.children ? `<span class="pf-v6-c-menu__item-toggle-icon">${icon('caret', 'vm-v2-menu-caret')}</span>` : ''}</span>`;
      if (action.children) {
        item.setAttribute('aria-haspopup', 'menu');
        item.setAttribute('aria-expanded', 'false');
      }
      item.disabled = !!action.disabled;
      if (action.reason) item.title = action.reason;
      row.append(item);
      menu.querySelector('ul').append(row);
    });
    document.body.append(menu);
    const bounds = trigger.getBoundingClientRect();
    // Position values depend on the clicked element and viewport.
    menu.style.left = `${Math.max(8, Math.min(bounds.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.min(bounds.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
    menu.querySelector('button:not(:disabled)')?.focus();
    menu.addEventListener('keydown', (event) => {
      if (
        event.key === 'ArrowRight' &&
        document.activeElement.getAttribute('aria-haspopup') === 'menu'
      ) {
        event.preventDefault();
        document.activeElement.click();
        return;
      }
      const submenu = document.activeElement.closest('.vm-v2-submenu');
      if (event.key === 'ArrowLeft' && submenu) {
        event.preventDefault();
        const parent = submenu.parentElement.querySelector('button');
        submenu.remove();
        parent.setAttribute('aria-expanded', 'false');
        parent.focus();
        return;
      }
      const items = [...(submenu || menu).querySelectorAll('button:not(:disabled)')].filter(
        (item) => submenu || !item.closest('.vm-v2-submenu'),
      );
      const current = items.indexOf(document.activeElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        items[
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        ]?.focus();
      }
    });
  };
  const cardKebab = (name, actions) => {
    const trigger = button(
      '',
      (event) => showCardMenu(event.currentTarget, actions()),
      'pf-v6-c-button pf-m-plain',
    );
    trigger.innerHTML = icon('kebab');
    trigger.setAttribute('aria-label', `Actions for ${name}`);
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    return trigger;
  };

  const snapshotDisks = (vm) => {
    const enriched = enrichVm(vm);
    const source = (enriched.disks || []).filter(
      (disk) => !/cloud.?init|sysprep/i.test(normalizeDisk(disk).name),
    );
    return source.map((disk, index) => {
      const detail = normalizeDisk(disk);
      const excluded =
        disk.snapshotSupported === false ||
        disk.storageClassSupportsSnapshots === false ||
        snapshotScenario() === 'config-only' ||
        (snapshotScenario() === 'partial-disks' && index === source.length - 1);
      const label =
        detail.bootable || /rootdisk/i.test(detail.name)
          ? 'Boot disk'
          : `Additional disk ${source.slice(0, index + 1).filter((item) => !normalizeDisk(item).bootable).length}`;
      return {
        label,
        supported: !excluded,
        reason: disk.snapshotUnsupportedReason || 'Its storage tier doesn’t support snapshots.',
        size: typeof disk.size === 'number' ? `${disk.size} ${disk.unit || 'GiB'}` : '',
      };
    });
  };

  const snapshotsFor = (vm) => {
    const canonical = VMS.find((item) => item.name === vm.name) || vm;
    if (!Array.isArray(canonical.snapshots))
      canonical.snapshots = [
        {
          name: `${vm.name}-snapshot-20261203-121154`,
          created: Date.parse('2026-12-03T11:11:54Z'),
          status: 'Succeeded',
          ready: true,
          description: 'Before configuration changes',
          disks:
            snapshotScenario() === 'unknown-coverage'
              ? undefined
              : snapshotDisks(vm).filter((disk) => disk.supported),
          _demoDiskCoverage: snapshotDisks(vm).filter((disk) => disk.supported),
          excludedDisks: snapshotDisks(vm).filter((disk) => !disk.supported),
        },
        {
          name: `${vm.name}-snapshot-20261203-121155`,
          created: Date.parse('2026-12-03T11:11:55Z'),
          status: 'Succeeded',
          ready: true,
          description: 'Before an application update',
          disks:
            snapshotScenario() === 'unknown-coverage'
              ? undefined
              : snapshotDisks(vm).filter((disk) => disk.supported),
          _demoDiskCoverage: snapshotDisks(vm).filter((disk) => disk.supported),
          excludedDisks: snapshotDisks(vm).filter((disk) => !disk.supported),
        },
      ];
    return canonical.snapshots;
  };
  const snapshotCoverageKnown = (snapshot) =>
    Array.isArray(snapshot.disks) && Array.isArray(snapshot.excludedDisks);
  const restoreUnavailableReason = (vm, snapshot) => {
    const current = VMS.find((item) => item.name === vm.name);
    if (!snapshotCanManage(vm)) return 'You do not have permission to restore snapshots';
    if (!current) return 'This VM is no longer available';
    if (snapshotBusyReason(current)) return snapshotBusyReason(current);
    if (current.status !== 'stopped' || isPowerOperationBusy(current))
      return 'Stop the VM before restoring this snapshot';
    if (snapshot.status !== 'Succeeded' || snapshot.ready !== true)
      return 'Only Ready snapshots can be restored';
    if (!snapshotsFor(current).includes(snapshot)) return 'This snapshot is no longer available';
    if (!snapshotCoverageKnown(snapshot))
      return 'Refresh snapshot details to load disk information before restoring';
    return '';
  };
  const snapshotRestoreScope = (snapshot) => {
    if (!snapshotCoverageKnown(snapshot))
      return '<p>Disk information is unavailable. Refresh snapshot details before restoring.</p>';
    if (!snapshot.disks.length)
      return '<p>This snapshot contains only VM configuration. It has no disk data to restore.</p>';
    const excluded = snapshot.excludedDisks || [];
    return `<p>This snapshot contains the VM configuration and ${snapshot.disks.length} ${snapshot.disks.length === 1 ? 'disk' : 'disks'}.</p>${excluded.length ? `<div class="pf-v6-c-alert pf-m-warning pf-m-inline" role="status">${snapshotAlertHtml('Some disk data is not included', `Disk data for ${excluded.map((disk) => disk.label).join(', ')} cannot be recovered from this snapshot.`)}</div>` : ''}`;
  };
  const openRestoreSnapshot = (vm, snapshot, trigger) => {
    if (restoreUnavailableReason(vm, snapshot)) return;
    showDialog(
      'Restore snapshot',
      `<div class="vm-v2-form"><p>Restore <strong>${escape(vm.name)}</strong> from <strong>${escape(snapshot.name)}</strong>?</p>${snapshotRestoreScope(snapshot)}<p>${snapshot.disks?.length ? 'Changes to the VM configuration and included disks made after this snapshot will be lost.' : 'Changes to the VM configuration made after this snapshot will be lost.'} To keep the VM’s current state, take another snapshot before restoring.</p><p id="snapshot-restore-error" class="vm-v2-error" role="alert" hidden></p></div>`,
      trigger,
    );
    document.getElementById('snapshot-modal-footer').append(
      button(
        'Restore',
        () => {
          const reason = restoreUnavailableReason(vm, snapshot);
          if (reason) {
            document.getElementById('snapshot-restore-error').hidden = false;
            document.getElementById('snapshot-restore-error').textContent = `${reason}.`;
            return;
          }
          const current = VMS.find((item) => item.name === vm.name);
          current._snapshotRestorePending = snapshot.name;
          current._snapshotRestoreError = null;
          const restoreFails = snapshotScenario() === 'restore-failed';
          closeSnapshotModal();
          renderVmDetail();
          toast('Snapshot restoration started.', 'info');
          // Simulated prototype result; production must wait for backend confirmation.
          setTimeout(() => {
            current._snapshotRestorePending = null;
            if (restoreFails)
              current._snapshotRestoreError = {
                snapshotName: snapshot.name,
                message:
                  'The VM wasn’t fully restored. Its previous disk data may no longer be available. Restore this snapshot again.',
              };
            else snapshot.lastRestored = Date.now();
            if (state.selectedVmName === current.name) renderVmDetail();
            toast(
              restoreFails
                ? 'VM restoration failed. Open the Snapshots tab to try again.'
                : `VM “${current.name}” restored from snapshot. The VM is stopped.`,
              restoreFails ? 'danger' : 'success',
            );
          }, 4000);
        },
        'pf-v6-c-button pf-m-primary',
      ),
      button('Cancel', closeSnapshotModal, 'pf-v6-c-button pf-m-link'),
    );
    startDialogFocus('#snapshot-modal-footer .pf-m-link');
  };
  const closeSnapshotPopover = (restoreFocus = false) => {
    const trigger = snapshotPopoverTrigger;
    document.getElementById('vm-v2-snapshot-popover')?.remove();
    trigger?.setAttribute('aria-expanded', 'false');
    snapshotPopoverTrigger = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  };
  const openSnapshotPopover = (vm, snapshot, trigger) => {
    if (snapshotPopoverTrigger === trigger) {
      closeSnapshotPopover(true);
      return;
    }
    closeSnapshotPopover();
    closeDiskImagePopover();
    closeCardMenu();
    snapshotPopoverTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    const pop = document.createElement('div');
    pop.id = 'vm-v2-snapshot-popover';
    pop.className = 'pf-v6-c-popover pf-m-left';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-labelledby', 'vm-v2-snapshot-popover-title');
    pop.innerHTML = `<div class="pf-v6-c-popover__arrow"></div><div class="pf-v6-c-popover__content"><button type="button" class="pf-v6-c-button pf-m-plain pf-v6-c-popover__close" id="vm-v2-snapshot-popover-close" aria-label="Close snapshot details"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button><h3 class="pf-v6-c-popover__header" id="vm-v2-snapshot-popover-title">${escape(snapshot.name)}</h3><div class="pf-v6-c-popover__body"><dl class="vm-v2-snapshot-dl"><dt>Status</dt><dd>${snapshot.status === 'Succeeded' ? icon('check') : `<i class="fa-solid fa-${snapshot.status === 'Failed' ? 'circle-exclamation' : 'hourglass-half'}" aria-hidden="true"></i>`} ${escape(snapshot.status)}</dd><dt>Created</dt><dd>${escape(dateLabel(snapshot.created))}</dd><dt>Indications</dt><dd>${snapshot.indications?.map((value) => `<span class="pf-v6-c-label pf-m-compact">${escape(value)}</span>`).join(' ') || '—'}</dd>${snapshot.lastRestored ? `<dt>Last restored</dt><dd>${escape(dateLabel(snapshot.lastRestored))}</dd>` : ''}</dl>${snapshot.failureReason ? `<p>${escape(snapshot.failureReason)}</p>` : ''}${vm._snapshotRestorePending === snapshot.name ? '<p role="status">Restoring VM…</p>' : ''}</div></div>`;
    document.body.append(pop);
    pop.querySelector('button').addEventListener('click', () => closeSnapshotPopover(true));
    positionDetailPopover(pop, trigger, 'vm-v2-snapshot-popover-close');
  };
  const renderSnapshotRows = (vm) => {
    const body = document.getElementById('vm-v2-snapshot-rows');
    if (!body || body.dataset.vm !== vm.name) return;
    const overview = (selectedTabs.get(vm.name) || 'overview') === 'overview';
    const listState = snapshotListState(vm);
    if (listState !== 'ready') {
      body.innerHTML = `<tr><td colspan="6" class="vm-v2-snapshot-empty" role="${listState === 'failed' ? 'alert' : 'status'}">${listState === 'loading' ? '<i class="fa-solid fa-hourglass-half" aria-hidden="true"></i> Loading snapshots…' : 'Couldn’t load snapshots. <button type="button" class="pf-v6-c-button pf-m-link" data-retry-snapshots>Try again</button>'}</td></tr>`;
      body.querySelector('[data-retry-snapshots]')?.addEventListener('click', () => {
        const key = `${vm.name}:${snapshotScenario()}`;
        snapshotListStates.set(key, 'loading');
        renderVmDetail();
        setTimeout(() => {
          snapshotListStates.set(key, 'ready');
          if (state.selectedVmName === vm.name) renderVmDetail();
        }, 4000);
      });
      return;
    }
    const snapshots = snapshotsFor(vm);
    body
      .closest('[data-vm-v2-card]')
      .querySelectorAll('.vm-v2-snapshot-filter label')
      .forEach((label) => {
        const status = label.querySelector('input').value;
        label.querySelector('.pf-v6-c-badge').textContent = snapshots.filter(
          (snapshot) => snapshot.status === status,
        ).length;
      });
    const clear = body.closest('[data-vm-v2-card]').querySelector('[data-clear-snapshot-filters]');
    const filter = snapshotFilters.get(vm.name) || { search: '', statuses: [] };
    if (clear) clear.hidden = !filter.search && !filter.statuses.length;
    const visible = snapshots
      .map((snapshot, index) => ({ snapshot, index }))
      .filter(
        ({ snapshot }) =>
          overview ||
          (snapshot.name.toLowerCase().includes(filter.search.toLowerCase()) &&
            (!filter.statuses.length || filter.statuses.includes(snapshot.status))),
      );
    body.innerHTML = visible.length
      ? visible
          .map(
            ({ snapshot, index }) =>
              `<tr><td><span class="vm-v2-snapshot-overview-icon" aria-label="${escape(snapshot.status)}">${snapshot.status === 'Succeeded' ? icon('check') : `<i class="fa-solid fa-${snapshot.status === 'Failed' ? 'circle-exclamation' : 'hourglass-half'}" aria-hidden="true"></i>`}</span><button type="button" class="name-link name-link--dotted vm-v2-snapshot-name" aria-haspopup="dialog" aria-expanded="false" data-snapshot-details="${index}">${escape(snapshot.name)}</button></td><td>${escape(dateLabel(snapshot.created))}</td><td>${snapshot.status === 'Failed' ? `<button type="button" class="vm-v2-snapshot-failure" data-snapshot-details="${index}" aria-label="Failed. Show details for snapshot ${escape(snapshot.name)}"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i><span>Failed</span></button>` : `${snapshot.status === 'Succeeded' ? icon('check') : '<i class="fa-solid fa-hourglass-half" aria-hidden="true"></i>'} ${escape(snapshot.status)}`}</td><td>${snapshot.lastRestored ? escape(dateLabel(snapshot.lastRestored)) : '—'}</td><td>${snapshot.indications?.map((value) => `<span class="pf-v6-c-label pf-m-compact">${escape(value)}</span>`).join(' ') || '—'}</td><td data-snapshot-actions="${index}"></td></tr>`,
          )
          .join('')
      : `<tr><td colspan="6" class="vm-v2-snapshot-empty">${snapshots.length ? 'No snapshots match your filters' : 'No snapshots yet'}</td></tr>`;
    body.querySelectorAll('[data-snapshot-actions]').forEach((cell) => {
      const snapshot = snapshots[Number(cell.dataset.snapshotActions)];
      cell.append(
        cardKebab(`snapshot ${snapshot.name}`, () => [
          {
            label: 'Restore VM from snapshot',
            disabled: !!restoreUnavailableReason(vm, snapshot),
            reason: restoreUnavailableReason(vm, snapshot),
            run: () => openRestoreSnapshot(vm, snapshot, cell.querySelector('button')),
          },
          {
            label: 'Delete',
            disabled:
              !snapshotCanManage(vm) ||
              !!snapshotBusyReason(vm) ||
              vm.status === 'deleting' ||
              snapshot.status === 'In progress',
            reason: !snapshotCanManage(vm)
              ? 'You do not have permission to delete snapshots'
              : snapshotBusyReason(vm)
                ? snapshotBusyReason(vm)
                : vm.status === 'deleting'
                  ? 'Changes are unavailable while the VM is being deleted'
                  : snapshot.status === 'In progress'
                    ? 'Wait for snapshot creation to finish'
                    : '',
            run: () => openDeleteSnapshot(vm, snapshot, cell.querySelector('button')),
          },
        ]),
      );
    });
    body
      .querySelectorAll('[data-snapshot-details]')
      .forEach((trigger) =>
        trigger.addEventListener('click', () =>
          overview
            ? openSnapshotPopover(vm, snapshots[Number(trigger.dataset.snapshotDetails)], trigger)
            : openSnapshotDetails(vm, snapshots[Number(trigger.dataset.snapshotDetails)], trigger),
        ),
      );
  };
  const snapshotDeleteUnavailableReason = (vm, snapshot) => {
    const current = VMS.find((item) => item.name === vm.name);
    if (!current)
      return 'This VM is no longer available. Close this dialog and return to the VM list.';
    if (!snapshotCanManage(current))
      return 'You no longer have permission to delete this snapshot.';
    if (snapshotBusyReason(current)) return `${snapshotBusyReason(current)}.`;
    if (current.status === 'deleting')
      return 'This VM is being deleted. Snapshot changes are unavailable.';
    if (snapshot.status === 'In progress')
      return 'Wait for snapshot creation to finish before deleting it.';
    if (!snapshotsFor(current).includes(snapshot))
      return 'This snapshot is no longer available. Close this dialog to refresh the list.';
    return '';
  };
  const openDeleteSnapshot = (vm, snapshot, trigger) => {
    showDialog(
      'Delete snapshot?',
      `<p>Delete <strong>${escape(snapshot.name)}</strong>? This action cannot be undone. The VM will not be deleted.</p>${vm._snapshotRestoreError?.snapshotName === snapshot.name ? `<div class="pf-v6-c-alert pf-m-warning pf-m-inline" role="status">${snapshotAlertHtml('Snapshot needed for recovery', 'This snapshot is needed to retry the failed restore. Deleting it removes that recovery option.')}</div>` : ''}<p id="snapshot-delete-error" class="vm-v2-error" role="alert" hidden></p>`,
      trigger,
      vm.name,
    );
    document.getElementById('snapshot-modal-footer').append(
      button(
        'Delete',
        () => {
          const reason =
            snapshotScenario() === 'delete-unavailable'
              ? 'You no longer have permission to delete this snapshot. Close this dialog to continue.'
              : snapshotDeleteUnavailableReason(vm, snapshot);
          if (reason) {
            const error = document.getElementById('snapshot-delete-error');
            error.hidden = false;
            error.textContent = reason;
            return;
          }
          const snapshots = snapshotsFor(vm);
          const index = snapshots.indexOf(snapshot);
          if (snapshotScenario() === 'delete-failed' && !snapshot._deleteDemoFailedOnce) {
            snapshot._deleteDemoFailedOnce = true;
            const error = document.getElementById('snapshot-delete-error');
            error.hidden = false;
            error.textContent = 'Couldn’t delete this snapshot. It is still available. Try again.';
            document.querySelector('#snapshot-modal-footer .pf-m-danger').textContent =
              'Retry delete';
            return;
          }
          snapshots.splice(index, 1);
          closeSnapshotModal();
          renderVmDetail();
          document.querySelector('[data-take-snapshot]')?.focus();
          toast('Snapshot deleted.', 'success');
        },
        'pf-v6-c-button pf-m-danger',
      ),
      button('Cancel', closeSnapshotModal, 'pf-v6-c-button pf-m-link'),
    );
    startDialogFocus('#snapshot-modal-footer .pf-m-link');
  };
  const snapshotRestoreFailure = (vm) => {
    if (!vm._snapshotRestoreError) return null;
    const operation = document.createElement('div');
    operation.className = 'vm-v2-snapshot-operation';
    if (vm._snapshotRestoreError) {
      const failed = snapshotsFor(vm).find(
        (item) => item.name === vm._snapshotRestoreError.snapshotName,
      );
      operation.innerHTML = `<div class="pf-v6-c-alert pf-m-danger pf-m-inline" role="alert">${snapshotAlertHtml('VM restoration failed', `${failed ? vm._snapshotRestoreError.message : 'The VM wasn’t fully restored. The snapshot used for this restore is no longer available. View snapshots for other recovery options.'} Snapshot: ${vm._snapshotRestoreError.snapshotName}`)}<div class="pf-v6-c-alert__action-group"></div></div>`;
      if (failed) {
        const retry = button('Retry restore', (event) =>
          openRestoreSnapshot(vm, failed, event.currentTarget),
        );
        retry.disabled = !!restoreUnavailableReason(vm, failed);
        retry.title = restoreUnavailableReason(vm, failed);
        operation.querySelector('.pf-v6-c-alert__action-group').append(retry);
      } else {
        operation
          .querySelector('.pf-v6-c-alert__action-group')
          .append(
            button('View snapshots', () => document.getElementById('vm-v2-tab-snapshots')?.click()),
          );
      }
    }
    return operation;
  };
  const snapshotSection = (vm) => {
    const take = button('Take snapshot', (event) =>
      openSnapshotModal(vm.name, event.currentTarget),
    );
    take.disabled = !snapshotAllowed(vm);
    take.classList.toggle('pf-m-disabled', take.disabled);
    if (take.disabled) take.title = snapshotDisabledReason(vm);
    take.dataset.takeSnapshot = vm.name;
    const table = document.createElement('div');
    table.className = 'vm-overview__table-wrap';
    table.innerHTML = `<table class="overview-table" aria-label="Snapshots"><thead><tr><th scope="col">Name</th><th scope="col">Created</th><th scope="col">Status</th><th scope="col">Last restored</th><th scope="col">Indications</th><th scope="col"><span class="pf-v6-screen-reader">Actions</span></th></tr></thead><tbody id="vm-v2-snapshot-rows" data-vm="${escape(vm.name)}"></tbody></table>`;
    const actions = document.createElement('div');
    actions.className = 'vm-v2-snapshot-actions';
    const demo = document.createElement('div');
    demo.className = 'provisioning-demo-controls vm-v2-snapshot-demo';
    demo.innerHTML = `<span>Snapshot demo</span><select aria-label="Snapshot demo scenario">${Object.entries(
      SNAPSHOT_DEMO_SCENARIOS,
    )
      .map(
        ([value, label]) =>
          `<option value="${value}" ${snapshotScenario() === value ? 'selected' : ''}>${label}</option>`,
      )
      .join('')}</select>`;
    demo.querySelector('select').addEventListener('change', (event) => {
      const url = new URL(location.href);
      url.searchParams.set('snapshotDemo', event.target.value);
      history.replaceState(null, '', url);
      renderVmDetail();
    });
    actions.append(demo, take);
    const toolbar = document.createElement('div');
    toolbar.className = 'vm-v2-snapshot-toolbar';
    const filter = snapshotFilters.get(vm.name) || { search: '', statuses: [] };
    snapshotFilters.set(vm.name, filter);
    toolbar.innerHTML = `<details class="vm-v2-snapshot-filter"><summary class="pf-v6-c-button pf-m-secondary"><i class="fa-solid fa-filter" aria-hidden="true"></i> Filter <i class="fa-solid fa-caret-down" aria-hidden="true"></i></summary><div class="pf-v6-c-menu vm-v2-snapshot-filter-menu" role="group" aria-label="Snapshot status"><strong>Status</strong>${['Failed', 'In progress', 'Succeeded'].map((status) => `<label><input type="checkbox" value="${status}" ${filter.statuses.includes(status) ? 'checked' : ''} /> ${status} <span class="pf-v6-c-badge pf-m-read">${snapshotsFor(vm).filter((item) => item.status === status).length}</span></label>`).join('')}</div></details><label class="pf-v6-screen-reader" for="vm-v2-snapshot-search">Search snapshots by name</label><label class="pf-v6-screen-reader" for="vm-v2-snapshot-search-field">Search field</label><span class="pf-v6-c-form-control"><select id="vm-v2-snapshot-search-field"><option>Name</option></select>${selectUtilities}</span><span class="pf-v6-c-form-control"><input id="vm-v2-snapshot-search" type="search" placeholder="Search by name" value="${escape(filter.search)}" /></span><button type="button" class="pf-v6-c-button pf-m-link" data-clear-snapshot-filters hidden>Clear filters</button>`;
    toolbar.querySelector('input[type=search]').addEventListener('input', (event) => {
      filter.search = event.target.value;
      renderSnapshotRows(vm);
    });
    toolbar.querySelectorAll('input[type=checkbox]').forEach((input) =>
      input.addEventListener('change', () => {
        filter.statuses = [...toolbar.querySelectorAll('input:checked')].map((item) => item.value);
        renderSnapshotRows(vm);
      }),
    );
    toolbar.querySelector('[data-clear-snapshot-filters]').addEventListener('click', () => {
      filter.search = '';
      filter.statuses = [];
      toolbar.querySelector('input[type=search]').value = '';
      toolbar.querySelectorAll('input[type=checkbox]').forEach((input) => {
        input.checked = false;
      });
      renderSnapshotRows(vm);
    });
    const operation = document.createElement('div');
    operation.className = 'vm-v2-snapshot-operation';
    if (snapshotBusyReason(vm)) {
      operation.insertAdjacentHTML(
        'beforeend',
        `<div class="pf-v6-c-alert pf-m-info pf-m-inline" role="status"><div class="pf-v6-c-alert__icon"><i class="fa-solid fa-hourglass-half" aria-hidden="true"></i></div><h3 class="pf-v6-c-alert__title">${vm._snapshotRestorePending ? 'Restoring VM from snapshot' : 'Creating snapshot'}</h3><div class="pf-v6-c-alert__description">${vm._snapshotRestorePending ? `Restoring <strong>${escape(vm._snapshotRestorePending)}</strong>. You can edit the VM again when restoration is complete.` : 'You can edit the VM again when the snapshot is complete.'}</div></div>`,
      );
    }
    const section = card(vm, 'snapshots', 'Snapshots', [operation, toolbar, table], actions);
    return section;
  };

  const ensureDialog = () => {
    if (document.getElementById('snapshot-overlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'snapshot-overlay';
    overlay.className = 'pf-v6-c-backdrop vm-v2-dialog-backdrop';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML =
      '<div class="pf-v6-c-modal-box pf-m-md" role="dialog" aria-modal="true" aria-labelledby="snapshot-modal-title"><div class="pf-v6-c-modal-box__close"><button type="button" class="pf-v6-c-button pf-m-plain" id="snapshot-close" aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></div><header class="pf-v6-c-modal-box__header"><h2 class="pf-v6-c-modal-box__title" id="snapshot-modal-title">Take snapshot</h2></header><div class="pf-v6-c-modal-box__body" id="snapshot-modal-body"></div><footer class="pf-v6-c-modal-box__footer" id="snapshot-modal-footer"></footer></div>';
    document.body.append(overlay);
    document.getElementById('snapshot-close').addEventListener('click', closeSnapshotModal);
  };
  const closeSnapshotModal = () => {
    clearInterval(snapshotEligibilityTimer);
    clearTimeout(snapshotAvailabilityDemoTimer);
    snapshotEligibilityTimer = null;
    snapshotAvailabilityDemoTimer = null;
    const overlay = document.getElementById('snapshot-overlay');
    overlay?.classList.remove('pf-m-open');
    overlay?.setAttribute('aria-hidden', 'true');
    releaseVmDialogFocus('snapshot-overlay');
    snapshotVmName = null;
    if (snapshotAvailabilityRestore) {
      const { vm, previousStatus } = snapshotAvailabilityRestore;
      snapshotAvailabilityRestore = null;
      if (vm.status === 'deleting') {
        vm.status = previousStatus;
        if (state.selectedVmName === vm.name) renderVmDetail();
      }
    }
  };
  const showDialog = (title, html, trigger, vmName = '') => {
    ensureDialog();
    snapshotTrigger = trigger || document.activeElement;
    document.getElementById('snapshot-modal-title').textContent = title;
    document.getElementById('snapshot-vm-context')?.remove();
    const dialog = document.querySelector('#snapshot-overlay [role="dialog"]');
    dialog.removeAttribute('aria-describedby');
    if (vmName) {
      const context = document.createElement('p');
      context.id = 'snapshot-vm-context';
      context.className =
        title === 'Take snapshot'
          ? 'pf-v6-screen-reader'
          : 'pf-v6-c-modal-box__description vm-v2-snapshot-context';
      context.textContent = `VM: ${vmName}`;
      document.querySelector('#snapshot-overlay .pf-v6-c-modal-box__header').append(context);
      dialog.setAttribute('aria-describedby', context.id);
    }
    document.getElementById('snapshot-modal-body').innerHTML = html;
    document.getElementById('snapshot-modal-footer').replaceChildren();
    const overlay = document.getElementById('snapshot-overlay');
    overlay.classList.add('pf-m-open');
    overlay.setAttribute('aria-hidden', 'false');
  };
  const startDialogFocus = (selector) =>
    containVmDialogFocus('snapshot-overlay', selector, closeSnapshotModal, () => {
      if (snapshotTrigger?.isConnected) return snapshotTrigger;
      return (
        (snapshotTrigger?.id && document.getElementById(snapshotTrigger.id)) ||
        document.querySelector('#vm-detail-root h2')
      );
    });

  const snapshotAlertHtml = (title, description) =>
    `<div class="pf-v6-c-alert__icon"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i></div><h3 class="pf-v6-c-alert__title">${escape(title)}</h3><div class="pf-v6-c-alert__description">${escape(description)}</div>`;
  const showSnapshotError = (description, kind = 'request') => {
    let alert = document.getElementById('snapshot-request-error');
    if (!alert) {
      alert = document.createElement('div');
      alert.id = 'snapshot-request-error';
      alert.className = 'pf-v6-c-alert pf-m-danger pf-m-inline';
      alert.setAttribute('role', 'alert');
      document.querySelector('#snapshot-modal-body .vm-v2-form').prepend(alert);
    }
    if (alert.dataset.message === description && alert.dataset.errorKind === kind) return;
    alert.dataset.message = description;
    alert.dataset.errorKind = kind;
    alert.innerHTML = snapshotAlertHtml(
      kind === 'eligibility' ? 'Snapshot unavailable' : 'Couldn’t start snapshot',
      description,
    );
  };
  const syncSnapshotEligibility = () => {
    if (!snapshotVmName) return false;
    const vm = VMS.find((item) => item.name === snapshotVmName);
    const allowed = !!vm && snapshotAllowed(vm);
    const primary = document.querySelector('#snapshot-modal-footer .pf-m-primary');
    if (!primary) return allowed;
    if (!vm || vm.status !== 'running')
      document.querySelector('#snapshot-modal-body .pf-m-info')?.remove();
    else if (!document.querySelector('#snapshot-modal-body .pf-m-info')) {
      document
        .querySelector('#snapshot-modal-body .vm-v2-form')
        .insertAdjacentHTML('afterbegin', snapshotRunningNotice(vm));
    }
    if (!allowed) {
      const reason = vm
        ? `${snapshotDisabledReason(vm)}.`
        : 'This VM is no longer available. Close this dialog and select another VM.';
      showSnapshotError(reason, 'eligibility');
      primary.disabled = true;
      primary.classList.add('pf-m-disabled');
      primary.title = reason;
      primary.dataset.eligibilityBlocked = 'true';
      primary.setAttribute('aria-describedby', 'snapshot-request-error');
    } else if (primary.dataset.eligibilityBlocked) {
      document.querySelector('#snapshot-request-error[data-error-kind="eligibility"]')?.remove();
      primary.disabled = false;
      primary.classList.remove('pf-m-disabled');
      primary.title = '';
      delete primary.dataset.eligibilityBlocked;
      primary.removeAttribute('aria-describedby');
    }
    return allowed;
  };

  const canEditAccess = (vm) =>
    !!getActiveRole().canEditConfig &&
    !snapshotBusyReason(vm) &&
    vm.status !== 'deleting' &&
    !/win/i.test(vm.os || '');

  const openExternalIpEditor = (vm, trigger) => {
    const current = VMS.find((item) => item.name === vm.name);
    if (
      !current ||
      !getActiveRole().canEditConfig ||
      !!snapshotBusyReason(current) ||
      current.status === 'deleting' ||
      current.autoAttachExternalIp ||
      ['attaching', 'detaching'].includes(vmExternalIpStatus(current))
    )
      return;
    const attached = current.externalIpAttached ? current.externalIp : '';
    const available = availableExternalIps();
    showDialog(
      'Edit External IP',
      `<div class="vm-v2-form"><label class="pf-v6-c-form__label" for="vm-v2-external-ip">External IP</label><span class="pf-v6-c-form-control"><select id="vm-v2-external-ip"><option value="">Not attached</option>${attached ? `<option selected value="${escape(attached)}">${escape(attached)}</option>` : ''}${available
        .filter((ip) => ip.address !== attached)
        .map((ip) => `<option value="${escape(ip.address)}">${escape(ip.address)}</option>`)
        .join('')}</select>${selectUtilities}</span></div>`,
      trigger,
      vm.name,
    );
    const save = button(
      'Save',
      () => {
        const selected = document.getElementById('vm-v2-external-ip').value;
        if (selected === attached) return;
        closeSnapshotModal();
        if (!selected) toggleVmIpAttachment('external');
        else {
          if (attached) releaseExternalIp(attached);
          const row = available.find((ip) => ip.address === selected);
          beginAttachExternalIp(current, selected, !!row?.demoFail);
        }
      },
      'pf-v6-c-button pf-m-primary',
    );
    save.disabled = true;
    save.classList.add('pf-m-disabled');
    document.getElementById('vm-v2-external-ip').addEventListener('change', (event) => {
      save.disabled = event.target.value === attached;
      save.classList.toggle('pf-m-disabled', save.disabled);
    });
    document
      .getElementById('snapshot-modal-footer')
      .append(save, button('Cancel', closeSnapshotModal, 'pf-v6-c-button pf-m-link'));
    startDialogFocus('#vm-v2-external-ip');
  };

  const openAccessEditor = (vm, kind, trigger) => {
    const current = VMS.find((item) => item.name === vm.name);
    if (!current || !canEditAccess(current)) return;
    const ssh = kind === 'ssh';
    const options = secretsForProject(current.project || current.ns, ssh ? 'SSH' : 'USER_DATA');
    const selectedSecret = ssh ? current.sshSecretId || '' : current.cloudInitSecretId || '';
    const initialSource = current.cloudInitSource === 'secret' ? 'secret' : 'inline';
    const initialValue = current.cloudInit || '';
    const secretOptions = options
      .map(
        (secret) =>
          `<option value="${escape(secret.id)}" ${secret.id === selectedSecret ? 'selected' : ''}>${escape(secret.name)}</option>`,
      )
      .join('');
    showDialog(
      ssh ? 'Edit SSH public key' : 'Edit cloud-init',
      `<div class="vm-v2-form">${ssh ? '' : `<fieldset class="pf-v6-c-form__fieldset"><legend class="pf-v6-c-form__label">Configuration source</legend><label class="pf-v6-c-radio"><input type="radio" class="pf-v6-c-radio__input" name="vm-v2-init-source" value="inline" ${current.cloudInitSource !== 'secret' ? 'checked' : ''} /><span class="pf-v6-c-radio__label">Enter a value</span></label><label class="pf-v6-c-radio"><input type="radio" class="pf-v6-c-radio__input" name="vm-v2-init-source" value="secret" ${current.cloudInitSource === 'secret' ? 'checked' : ''} /><span class="pf-v6-c-radio__label">Select a secret</span></label></fieldset><div id="vm-v2-init-value-group"><label class="pf-v6-c-form__label" for="vm-v2-init-value">Configuration</label><span class="pf-v6-c-form-control"><textarea id="vm-v2-init-value" rows="6">${escape(current.cloudInit || '')}</textarea></span></div>`}<div id="vm-v2-access-secret-group"><label class="pf-v6-c-form__label" for="vm-v2-access-secret">${ssh ? 'SSH public key secret' : 'Cloud-init secret'}</label><span class="pf-v6-c-form-control"><select id="vm-v2-access-secret"><option value="">${ssh ? 'Not configured' : 'Select a secret'}</option>${secretOptions}</select>${selectUtilities}</span>${options.length ? '' : `<p class="form-helper">No ${ssh ? 'SSH' : 'cloud-init'} secrets are available in this project.</p>`}<p class="vm-v2-error" id="vm-v2-access-error" role="status"></p></div></div>`,
      trigger,
    );
    const syncSource = () => {
      if (ssh) return;
      const secret =
        document.querySelector('[name="vm-v2-init-source"]:checked')?.value === 'secret';
      document.getElementById('vm-v2-init-value-group').hidden = secret;
      document.getElementById('vm-v2-access-secret-group').hidden = !secret;
    };
    document
      .querySelectorAll('[name="vm-v2-init-source"]')
      .forEach((radio) => radio.addEventListener('change', syncSource));
    syncSource();
    document.getElementById('snapshot-modal-footer').append(
      button(
        'Save',
        () => {
          if (!canEditAccess(current)) return;
          const source = ssh
            ? 'secret'
            : document.querySelector('[name="vm-v2-init-source"]:checked').value;
          const secretId = document.getElementById('vm-v2-access-secret').value;
          if (!ssh && source === 'secret' && !options.some((secret) => secret.id === secretId)) {
            document.getElementById('vm-v2-access-error').textContent =
              'Select a cloud-init secret.';
            document.getElementById('vm-v2-access-secret').focus();
            return;
          }
          if (ssh) current.sshSecretId = secretId;
          else {
            current.cloudInitSource = source;
            current.cloudInitSecretId = source === 'secret' ? secretId : '';
            current.cloudInit =
              source === 'inline' ? document.getElementById('vm-v2-init-value').value : '';
          }
          closeSnapshotModal();
          renderVmDetail();
          toast(ssh ? 'SSH public key updated.' : 'Cloud-init updated.', 'success');
        },
        'pf-v6-c-button pf-m-primary',
      ),
      button('Cancel', closeSnapshotModal, 'pf-v6-c-button pf-m-link'),
    );
    const syncSave = () => {
      const source = ssh
        ? 'secret'
        : document.querySelector('[name="vm-v2-init-source"]:checked').value;
      const secret = document.getElementById('vm-v2-access-secret').value;
      const changed = ssh
        ? secret !== selectedSecret
        : source !== initialSource ||
          (source === 'secret'
            ? secret !== selectedSecret
            : document.getElementById('vm-v2-init-value').value !== initialValue);
      const save = document.querySelector('#snapshot-modal-footer .pf-m-primary');
      save.disabled = !changed;
      save.classList.toggle('pf-m-disabled', save.disabled);
      save.title = changed ? '' : 'No changes to save';
    };
    document
      .querySelectorAll(
        '#snapshot-modal-body input, #snapshot-modal-body textarea, #snapshot-modal-body select',
      )
      .forEach((input) => {
        input.addEventListener('input', syncSave);
        input.addEventListener('change', syncSave);
      });
    syncSave();
    startDialogFocus(
      ssh || current.cloudInitSource === 'secret' ? '#vm-v2-access-secret' : '#vm-v2-init-value',
    );
  };

  const openSnapshotDetails = (vm, snapshot, trigger) => {
    showDialog(
      'Snapshot details',
      `${snapshot.status === 'Failed' ? `<div class="pf-v6-c-alert pf-m-danger pf-m-inline vm-v2-snapshot-result" role="alert">${snapshotAlertHtml('Snapshot failed', snapshot.failureReason || 'We couldn’t create this snapshot. Try taking another snapshot.')}</div>` : ''}<dl class="pf-v6-c-description-list"><div class="pf-v6-c-description-list__group"><dt class="pf-v6-c-description-list__term">Name</dt><dd class="pf-v6-c-description-list__description">${escape(snapshot.name)}</dd></div><div class="pf-v6-c-description-list__group"><dt class="pf-v6-c-description-list__term">Status</dt><dd class="pf-v6-c-description-list__description">${escape(snapshot.status)}</dd></div><div class="pf-v6-c-description-list__group"><dt class="pf-v6-c-description-list__term">Description</dt><dd class="pf-v6-c-description-list__description">${escape(snapshot.description || 'Not provided')}</dd></div><div class="pf-v6-c-description-list__group"><dt class="pf-v6-c-description-list__term">Included disks</dt><dd class="pf-v6-c-description-list__description">${snapshotCoverageKnown(snapshot) ? snapshot.disks.map((disk) => escape(disk.label)).join(', ') || 'None — configuration only' : 'Disk information unavailable. Refresh details before restoring.'}</dd></div></dl>`,
      trigger,
      vm.name,
    );
    if (!snapshotCoverageKnown(snapshot)) {
      const refresh = button('Refresh details', () => {
        if (snapshot._demoDiskCoverage) {
          snapshot.disks = snapshot._demoDiskCoverage;
          delete snapshot._demoDiskCoverage;
          const source = snapshotTrigger;
          closeSnapshotModal();
          openSnapshotDetails(vm, snapshot, source);
        } else {
          const description = document.querySelector(
            '#snapshot-modal-body .pf-v6-c-description-list__group:last-child dd',
          );
          description.setAttribute('role', 'alert');
          description.textContent =
            'Couldn’t load disk information. Close this dialog and try again.';
        }
      });
      document.getElementById('snapshot-modal-footer').append(refresh);
    }
    if (snapshot.status === 'Failed') {
      const take = button(
        'Take snapshot',
        () => {
          const source = snapshotTrigger;
          closeSnapshotModal();
          requestAnimationFrame(() =>
            openSnapshotModal(vm.name, source, {
              description: snapshot.description,
            }),
          );
        },
        'pf-v6-c-button pf-m-primary',
      );
      const current = VMS.find((item) => item.name === vm.name);
      take.disabled = !current || !snapshotAllowed(current);
      take.classList.toggle('pf-m-disabled', take.disabled);
      if (take.disabled)
        take.title = current ? snapshotDisabledReason(current) : 'This VM is no longer available';
      document.getElementById('snapshot-modal-footer').append(take);
    }
    document
      .getElementById('snapshot-modal-footer')
      .append(button('Close', closeSnapshotModal, 'pf-v6-c-button pf-m-link'));
    startDialogFocus('#snapshot-close');
  };

  const validateSnapshot = (vm) => {
    const input = document.getElementById('snapshot-name');
    const name = input.value.trim();
    const message = !name
      ? 'Enter a snapshot name.'
      : name.length > 253 ||
          !/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*$/.test(name)
        ? 'Use lowercase letters, numbers, hyphens or periods. Start and end with a letter or number.'
        : snapshotsFor(vm).some((snapshot) => snapshot.name === name)
          ? 'A snapshot with this name already exists. Enter a different name.'
          : '';
    document.getElementById('snapshot-name-error').textContent = message;
    input.setAttribute('aria-invalid', String(!!message));
    if (message) {
      input.focus();
      return false;
    }
    return true;
  };
  const saveSnapshot = () => {
    const vm = VMS.find((item) => item.name === snapshotVmName);
    if (!syncSnapshotEligibility() || !vm || !validateSnapshot(vm)) return;
    const scenario = snapshotScenario();
    if (scenario === 'request-rejected' && !requestRejectedOnce) {
      requestRejectedOnce = true;
      showSnapshotError(
        'The snapshot service is temporarily unavailable. Wait a moment, then try again.',
      );
      document.getElementById('snapshot-request-error').scrollIntoView({ block: 'nearest' });
      return;
    }
    document.getElementById('snapshot-request-error')?.remove();
    const snapshot = {
      name: document.getElementById('snapshot-name').value.trim(),
      description: document.getElementById('snapshot-description').value.trim(),
      created: Date.now(),
      status: 'In progress',
      ready: false,
      indications:
        vm.status === 'running'
          ? snapshotGuestAgentMissing(vm)
            ? ['Online', 'Crash-consistent']
            : ['Online']
          : [],
      disks: snapshotDisks(vm).filter((disk) => disk.supported),
      excludedDisks: snapshotDisks(vm).filter((disk) => !disk.supported),
    };
    snapshotsFor(vm).unshift(snapshot);
    vm._snapshotCreatePending = snapshot.name;
    closeSnapshotModal();
    renderVmDetail();
    toast('Snapshot creation started.');
    // Simulated result; readiness and failure in production must come from the API.
    setTimeout(() => {
      vm._snapshotCreatePending = null;
      snapshot.status = scenario === 'creation-failed' ? 'Failed' : 'Succeeded';
      snapshot.ready = snapshot.status === 'Succeeded';
      if (!snapshot.ready)
        snapshot.failureReason =
          'A storage problem prevented this snapshot from completing. Take another snapshot.';
      if (state.selectedVmName === vm.name) renderVmDetail();
      toast(
        snapshot.ready
          ? `Snapshot “${snapshot.name}” created.`
          : `Snapshot “${snapshot.name}” failed. Open its details for more information.`,
        snapshot.ready ? 'success' : 'danger',
      );
    }, 4000);
  };
  const openSnapshotModal = (name, trigger, draft = {}) => {
    const vm = VMS.find((item) => item.name === name);
    if (!vm || !snapshotAllowed(vm)) return;
    closeCardMenu();
    closeVmKebabMenu();
    const disks = snapshotDisks(vm);
    const included = disks.filter((disk) => disk.supported);
    const excluded = disks.filter((disk) => !disk.supported);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const baseName = `${vm.name.slice(0, 210)}-snapshot-${stamp}`;
    let proposedName = baseName;
    for (
      let suffix = 2;
      snapshotsFor(vm).some((snapshot) => snapshot.name === proposedName);
      suffix++
    )
      proposedName = `${baseName}-${suffix}`;
    showDialog(
      'Take snapshot',
      `<div class="vm-v2-form">${snapshotRunningNotice(vm)}<div class="pf-v6-c-form__group"><label class="pf-v6-c-form__label" for="snapshot-name">Name <span class="pf-v6-c-form__label-required" aria-hidden="true">*</span></label><span class="pf-v6-c-form-control"><input id="snapshot-name" required aria-describedby="snapshot-name-error" value="${escape(proposedName)}" /></span><div class="vm-v2-error" id="snapshot-name-error" aria-live="polite"></div></div><div class="pf-v6-c-form__group"><label class="pf-v6-c-form__label" for="snapshot-description">Description</label><span class="pf-v6-c-form-control"><textarea id="snapshot-description" rows="3"></textarea></span></div>${excluded.length && included.length ? `<div class="pf-v6-c-alert pf-m-warning pf-m-inline" role="status"><div class="pf-v6-c-alert__icon"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></div><h3 class="pf-v6-c-alert__title">Some disks won’t be included</h3><div class="pf-v6-c-alert__description"><ul class="pf-v6-c-list">${excluded.map((disk) => `<li><strong>${escape(disk.label)}</strong> won’t be included in this snapshot. ${escape(disk.reason)}</li>`).join('')}</ul></div></div>` : ''}${included.length ? `<div class="pf-v6-c-expandable-section vm-v2-snapshot-disks"><button type="button" class="pf-v6-c-button pf-m-plain vm-v2-disks-toggle" id="snapshot-disks-toggle" aria-expanded="false" aria-controls="snapshot-included-disks">${icon('caret')}<span>Disks included in this snapshot (${included.length})</span></button><ul class="vm-v2-disk-list" id="snapshot-included-disks" hidden>${included.map((disk) => `<li>${escape(disk.label)}${disk.size ? ` — ${escape(disk.size)}` : ''}</li>`).join('')}</ul></div>` : '<div class="pf-v6-c-alert pf-m-warning pf-m-inline" role="status"><div class="pf-v6-c-alert__icon"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i></div><h3 class="pf-v6-c-alert__title">Configuration-only snapshot</h3><div class="pf-v6-c-alert__description">Only the VM configuration will be saved. No disks will be included.</div></div>'}</div>`,
      trigger,
      vm.name,
    );
    if (draft.description)
      document.getElementById('snapshot-description').value = draft.description;
    document.getElementById('snapshot-disks-toggle')?.addEventListener('click', (event) => {
      const toggle = event.currentTarget;
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.closest('.vm-v2-snapshot-disks').classList.toggle('pf-m-expanded', open);
      document.getElementById('snapshot-included-disks').hidden = !open;
    });
    snapshotVmName = name;
    requestRejectedOnce = false;
    const footer = document.getElementById('snapshot-modal-footer');
    footer.append(
      button('Take snapshot', saveSnapshot, 'pf-v6-c-button pf-m-primary'),
      button('Cancel', closeSnapshotModal, 'pf-v6-c-button pf-m-link'),
    );
    startDialogFocus('#snapshot-name');
    snapshotEligibilityTimer = setInterval(syncSnapshotEligibility, 250);
    if (snapshotScenario() === 'unavailable')
      snapshotAvailabilityDemoTimer = setTimeout(() => {
        snapshotAvailabilityRestore = { vm, previousStatus: vm.status };
        vm.status = 'deleting';
        syncSnapshotEligibility();
        if (state.selectedVmName === vm.name) renderVmDetail();
      }, 1000);
  };

  window.syncVmSnapshotAction = (vm) => {
    let row = document.getElementById('vm-kebab-snapshot-item');
    if (!row) {
      row = document.createElement('li');
      row.id = 'vm-kebab-snapshot-item';
      row.className = 'pf-v6-c-menu__list-item';
      row.setAttribute('role', 'none');
      document.getElementById('vm-kebab-delete-item').before(row);
    }
    const trigger = button(
      'Take snapshot',
      () =>
        openSnapshotModal(
          vm.name,
          document.querySelector(`[data-vm-kebab="${CSS.escape(vm.name)}"]`),
        ),
      'pf-v6-c-menu__item',
    );
    trigger.setAttribute('role', 'menuitem');
    trigger.disabled = !snapshotAllowed(vm);
    if (trigger.disabled) trigger.title = snapshotDisabledReason(vm);
    row.replaceChildren(trigger);
    if (snapshotBusyReason(vm))
      document
        .querySelectorAll('#vm-kebab-menu button:not([data-action="console"])')
        .forEach((control) => {
          control.disabled = true;
          control.title = snapshotBusyReason(vm);
        });
  };

  window.renderVmOverviewV2 = (vm, root) => {
    closeCardMenu();
    const main = root.querySelector('.vm-overview-v2__main');
    const details = root.querySelector('[aria-labelledby="vm-overview-title"]');
    const configuration = root.querySelector('[aria-labelledby="vm-config-title"]');
    const access = root.querySelector('[aria-labelledby="vm-access-title"]');
    const network = root.querySelector('[aria-labelledby="vm-network-title"]');
    const storage = root.querySelector('[aria-labelledby="vm-storage-title"]');
    if (!main || !details || !configuration || !access || !network || !storage) return;
    const title = root.querySelector('.ethan-detail-header__title');
    root.querySelectorAll('.vm-edit-inline').forEach((control) => {
      control.innerHTML = icon('edit');
    });
    if (!title.querySelector('.vm-header-status'))
      title.insertAdjacentHTML(
        'beforeend',
        ` <button type="button" class="pf-v6-c-label pf-m-grey pf-m-compact vm-header-status" data-status-popover="${['failed', 'error', 'ErrorPvcNotFound'].includes(vm.status) ? 'error' : vm.status}" data-status-vm="${escape(vm.name)}" aria-haspopup="dialog" aria-expanded="false"><span class="pf-v6-c-label__content"><span class="pf-v6-c-label__icon">${vm.status === 'running' ? icon('running') : statusIcon(vm.status)}</span><span class="pf-v6-c-label__text">${escape(vm.status[0].toUpperCase() + vm.status.slice(1))}</span></span></button>`,
      );
    const actions = root.querySelector('.ethan-detail-header__actions');
    const powerActions = document.createElement('div');
    powerActions.className = 'vm-v2-power-actions';
    const actionIcons = { start: 'play', stop: 'stop', restart: 'rotate-right', pause: 'pause' };
    [...actions.querySelectorAll('[data-vm-action]')]
      .sort(
        (a, b) =>
          ['stop', 'restart', 'pause', 'start'].indexOf(a.dataset.vmAction) -
          ['stop', 'restart', 'pause', 'start'].indexOf(b.dataset.vmAction),
      )
      .forEach((control) => {
        const label = control.textContent.trim();
        control.setAttribute('aria-label', label);
        if (!control.disabled) control.title = label;
        control.querySelector('.pf-v6-c-button__text').classList.add('pf-v6-screen-reader');
        control.classList.remove('pf-m-secondary');
        control.classList.add('pf-m-plain');
        control.insertAdjacentHTML(
          'afterbegin',
          `<i class="fa-solid fa-${actionIcons[control.dataset.vmAction]}" aria-hidden="true"></i>`,
        );
        powerActions.append(control);
      });
    actions.querySelector('.ethan-detail-header__actions-divider')?.after(powerActions);
    details.querySelector('h3').classList.add('pf-v6-screen-reader');
    const columns = document.createElement('div');
    columns.className = 'vm-v2-two-columns';
    columns.append(details, configuration);
    const getField = (container, label) =>
      [...container.querySelectorAll('.ethan-detail-field')].find(
        (field) => field.querySelector('.ethan-detail-field__label')?.textContent.trim() === label,
      );
    getField(details, 'Catalog item')?.remove();
    const configName = getField(configuration, 'Name');
    const instance = configuration.querySelector('.ethan-detail-col__subtitle-row');
    const metrics = ['vCPUs', 'Memory', 'GPU count', 'GPU type'].map((label) => {
      const field = getField(configuration, label);
      return {
        label,
        field,
        value: field?.querySelector('.ethan-detail-field__value').textContent.trim(),
      };
    });
    if (configName && instance) {
      instance.classList.add('ethan-detail-field');
      instance.querySelector('h4').classList.add('ethan-detail-field__label');
      const value = configName.querySelector('.ethan-detail-field__value');
      value.append(...instance.querySelectorAll('[data-edit-compute], [data-vm-configuration]'));
      instance.append(value);
      configName.remove();
      const summary = document.createElement('p');
      summary.className = 'vm-v2-hardware';
      const values = Object.fromEntries(metrics.map((item) => [item.label, item.value]));
      summary.textContent = [
        values.vCPUs ? `${values.vCPUs} ${Number(values.vCPUs) === 1 ? 'vCPU' : 'vCPUs'}` : '',
        values.Memory ? `${values.Memory} memory` : '',
        values['GPU count']
          ? `${values['GPU count']} ${Number(values['GPU count']) === 1 ? 'GPU' : 'GPUs'}${values['GPU type'] ? ` (${values['GPU type']})` : ''}`
          : '0 GPUs',
      ]
        .filter(Boolean)
        .join(' | ');
      metrics.forEach((item) => item.field?.remove());
      instance.after(summary);
    }
    const guestLabel = getField(configuration, 'Guest operating system family')?.querySelector(
      '.ethan-detail-field__label',
    );
    if (guestLabel) guestLabel.textContent = 'Guest OS family';
    const cardActions = () => {
      const list = [...root.querySelectorAll('[data-vm-action]')].map((control) => ({
        label: control.getAttribute('aria-label'),
        disabled: control.disabled,
        reason: control.title,
        run: () => control.click(),
      }));
      return [
        { label: 'Control', children: list },
        {
          label: 'Edit instance type',
          disabled: !canResizeVmInstanceType(vm) || !getActiveRole().canResizeInstanceType,
          reason: resizeVmInstanceTypeDisabledReason(vm),
          run: () => openEditComputeModal(),
        },
      ];
    };
    const accessTitle = access.querySelector('h3');
    accessTitle.classList.add('pf-v6-screen-reader');
    const accessColumns = document.createElement('div');
    accessColumns.className = 'vm-v2-two-columns';
    const accessLeft = document.createElement('div'),
      accessRight = document.createElement('div');
    [...access.children]
      .filter((node) => node !== accessTitle)
      .forEach((node) => {
        if (/Cloud-init|Sysprep/.test(node.textContent)) accessRight.append(node);
        else accessLeft.append(node);
      });
    accessColumns.append(accessLeft, accessRight);
    const ipAction = accessColumns.querySelector('[data-ip-toggle]');
    ipAction?.remove();
    const cloudField = getField(accessColumns, 'Cloud-init');
    const cloudValue = cloudField?.querySelector('.ethan-detail-field__value');
    if (cloudValue)
      cloudValue.textContent =
        vm.cloudInit || vm.cloudInitSecretId ? 'Configured' : 'Not configured';
    const ipField = accessColumns.querySelector('[aria-labelledby="vm-access-eip-title"]');
    if (ipField && ipAction) {
      const edit = button(
        '',
        (event) => openExternalIpEditor(vm, event.currentTarget),
        'pf-v6-c-button pf-m-plain vm-edit-inline',
      );
      edit.innerHTML = icon('edit');
      edit.setAttribute('aria-label', 'Edit External IP');
      edit.disabled = ipAction.disabled;
      edit.title = ipAction.disabled ? ipAction.title : 'Edit External IP';
      ipField.querySelector('.vm-access-section__host-row > span')?.append(edit);
    }
    const accessEditActions = /win/i.test(vm.os || '')
      ? []
      : [
          { label: 'Edit cloud-init', kind: 'cloud-init', field: 'Cloud-init' },
          { label: 'Edit SSH public key', kind: 'ssh', field: 'SSH public key' },
        ];
    accessEditActions.forEach((action) => {
      const field = getField(accessColumns, action.field);
      if (!field || !canEditAccess(vm)) return;
      const edit = button(
        '',
        (event) => openAccessEditor(vm, action.kind, event.currentTarget),
        'pf-v6-c-button pf-m-plain vm-edit-inline',
      );
      edit.innerHTML = icon('edit');
      edit.id = `vm-v2-edit-${action.kind}`;
      edit.setAttribute('aria-label', action.label);
      edit.title = action.label;
      const value = field.querySelector('.ethan-detail-field__value');
      value.classList.add('vm-v2-editable-value');
      value.append(edit);
    });
    const accessActions = () => [
      ...(ipAction
        ? [
            {
              label: 'Edit External IP',
              disabled: ipAction.disabled,
              reason: ipAction.title,
              run: () =>
                openExternalIpEditor(vm, root.querySelector('[aria-label="Edit External IP"]')),
            },
          ]
        : []),
      ...accessEditActions.map((action) => ({
        label: action.label,
        disabled: !canEditAccess(vm),
        reason:
          vm.status === 'deleting'
            ? 'Changes are unavailable while the VM is being deleted'
            : 'No configuration edits for this role',
        run: () =>
          openAccessEditor(vm, action.kind, root.querySelector(`[aria-label="${action.label}"]`)),
      })),
    ];
    const netButton = network.querySelector('#btn-overview-add-net');
    network.querySelector('.vm-overview-v2__section-head')?.remove();
    const diskButton = storage.querySelector('#btn-overview-add-disk');
    storage.querySelector('.vm-overview-v2__section-head')?.remove();
    const bootFields = [...storage.children].filter((node) =>
      node.classList.contains('ethan-detail-field'),
    );
    if (bootFields.length) {
      const bootColumns = document.createElement('div');
      bootColumns.className = 'vm-v2-two-columns';
      bootFields[0].before(bootColumns);
      bootColumns.append(...bootFields);
      if (storage.querySelector('.overview-table--storage caption')) {
        const divider = document.createElement('hr');
        divider.className = 'pf-v6-c-divider vm-v2-storage-divider';
        bootColumns.after(divider);
      }
    }
    const cards = document.createElement('div');
    cards.className = 'vm-v2-cards';
    const detailsCard = card(
      vm,
      'details',
      'Details',
      [columns],
      cardKebab('Details', cardActions),
    );
    const configHeading = configuration.querySelector('h3');
    configHeading.classList.add('vm-v2-card__config-title');
    detailsCard.querySelector('.vm-v2-card__actions').before(configHeading);
    cards.append(
      detailsCard,
      card(
        vm,
        'access',
        'Access and initial run',
        [accessColumns],
        cardKebab('Access and initial run', accessActions),
      ),
      card(vm, 'networking', 'Networking', [network], netButton),
      card(vm, 'storage', 'Storage', [storage], diskButton),
      snapshotSection(vm),
    );
    const notices = [...main.children].filter((node) => node.classList.contains('pf-v6-c-alert'));
    const restoreFailure = snapshotRestoreFailure(vm);
    main.replaceChildren(...notices, ...(restoreFailure ? [restoreFailure] : []), cards);
    const tabs = document.createElement('div');
    tabs.className = 'pf-v6-c-tabs vm-v2-tabs';
    tabs.innerHTML =
      '<ul class="pf-v6-c-tabs__list" role="tablist" aria-label="Virtual machine views"><li class="pf-v6-c-tabs__item pf-m-current" role="presentation"><button type="button" class="pf-v6-c-tabs__link" role="tab" data-vm-v2-tab="overview" aria-selected="true"><span class="pf-v6-c-tabs__item-text">Overview</span></button></li><li class="pf-v6-c-tabs__item" role="presentation"><button type="button" class="pf-v6-c-tabs__link" role="tab" disabled title="Metrics are not available in this mockup"><span class="pf-v6-c-tabs__item-text">Metrics</span></button></li><li class="pf-v6-c-tabs__item" role="presentation"><button type="button" class="pf-v6-c-tabs__link" role="tab" data-vm-v2-tab="snapshots" aria-selected="false"><span class="pf-v6-c-tabs__item-text">Snapshots</span></button></li></ul>';
    const tablist = tabs.querySelector('[role=tablist]');
    ['Alerts', 'Events', 'Diagnostics'].forEach((label) => {
      const item = document.createElement('li');
      item.className = 'pf-v6-c-tabs__item';
      item.setAttribute('role', 'presentation');
      item.innerHTML = `<button type="button" class="pf-v6-c-tabs__link" role="tab" disabled title="${label} are not available yet"><span class="pf-v6-c-tabs__item-text">${label}</span></button>`;
      tablist.append(item);
    });
    const diagnostics = document.createElement('section');
    diagnostics.dataset.vmV2Card = 'diagnostics';
    diagnostics.className = 'pf-v6-c-card vm-v2-card';
    diagnostics.innerHTML =
      '<div class="pf-v6-c-card__body"><h3>Diagnostics</h3><p>No diagnostic information is available for this VM.</p></div>';
    cards.append(diagnostics);
    root.querySelector('.ethan-detail-header').after(tabs);
    cards.id = 'vm-v2-tab-content';
    cards.setAttribute('role', 'tabpanel');
    tabs.querySelectorAll('[data-vm-v2-tab]').forEach((tab) => {
      tab.id = `vm-v2-tab-${tab.dataset.vmV2Tab}`;
      tab.setAttribute('aria-controls', cards.id);
    });
    const selectTab = (key) => {
      closeSnapshotPopover();
      cards.setAttribute('aria-labelledby', `vm-v2-tab-${key}`);
      selectedTabs.set(vm.name, key);
      tabs.querySelectorAll('[data-vm-v2-tab]').forEach((tab) => {
        const active = tab.dataset.vmV2Tab === key;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        tab.closest('li').classList.toggle('pf-m-current', active);
      });
      cards.querySelectorAll('[data-vm-v2-card]').forEach((section) => {
        section.hidden =
          key === 'overview'
            ? ['diagnostics', 'snapshots'].includes(section.dataset.vmV2Card)
            : section.dataset.vmV2Card !== key;
        section.classList.toggle(
          'vm-v2-snapshot-tab',
          key === 'snapshots' && section.dataset.vmV2Card === 'snapshots',
        );
        if (section.dataset.vmV2Card === 'snapshots') {
          const collapsed = key === 'overview' && (collapsedCards.has(`${vm.name}:snapshots`)
            ? !!collapsedCards.get(`${vm.name}:snapshots`)
            : !defaultExpandedCards.has('snapshots'));
          section.querySelector('.pf-v6-c-card__body').hidden = collapsed;
          section
            .querySelector('.vm-v2-card__toggle')
            .setAttribute('aria-expanded', String(!collapsed));
        }
      });
      renderSnapshotRows(vm);
    };
    tabs
      .querySelectorAll('[data-vm-v2-tab]')
      .forEach((tab) => tab.addEventListener('click', () => selectTab(tab.dataset.vmV2Tab)));
    tabs.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const choices = [...tabs.querySelectorAll('[data-vm-v2-tab]')];
      const current = choices.indexOf(document.activeElement);
      const index =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? choices.length - 1
            : (current + (event.key === 'ArrowRight' ? 1 : -1) + choices.length) % choices.length;
      choices[index].click();
      choices[index].focus();
    });
    selectTab(selectedTabs.get(vm.name) || 'overview');
    renderSnapshotRows(vm);
    if (snapshotBusyReason(vm)) {
      root
        .querySelectorAll(
          '[data-vm-action], #vm-detail-actions-btn, .vm-v2-card__actions button, [data-edit-compute], .vm-edit-inline, [data-ip-toggle], [aria-label^="Actions for"], [data-alert-resize-again], [data-alert-retry-attachment]',
        )
        .forEach((control) => {
          control.disabled = true;
          control.title = snapshotBusyReason(vm);
        });
    }
  };

  document.addEventListener('click', (event) => {
    if (
      !event.target.closest('#vm-v2-snapshot-popover') &&
      !event.target.closest('[data-snapshot-details]')
    )
      closeSnapshotPopover();
    if (
      !event.target.closest('#vm-v2-card-menu') &&
      !event.target.closest('[aria-label^="Actions for"]')
    )
      closeCardMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && snapshotPopoverTrigger) closeSnapshotPopover(true);
    if (event.key === 'Escape' && cardMenuTrigger) {
      const trigger = cardMenuTrigger;
      closeCardMenu();
      trigger.focus();
    }
  });
})();
