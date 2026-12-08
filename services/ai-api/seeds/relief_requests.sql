-- Synthetic demonstration data for the existing Flood Relief demo campaign.
-- Stable IDs and ON CONFLICT preserve existing rows and make reruns idempotent.
INSERT INTO public.relief_requests (
    id,
    campaign_id,
    title,
    description,
    location,
    people_affected,
    urgency,
    estimated_cost,
    status
)
VALUES
    (
        '61000000-0000-4000-8000-000000000001',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Emergency drinking water',
        '[Synthetic demo] Distribute safe drinking water to households isolated by floodwater.',
        'Pallikaranai, Chennai', 180, 'critical', 64000.00, 'pending'
    ),
    (
        '61000000-0000-4000-8000-000000000002',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Food kits for displaced families',
        '[Synthetic demo] Provide two-day food kits for families staying in a temporary community hall.',
        'Perungudi, Chennai', 96, 'high', 38500.00, 'approved'
    ),
    (
        '61000000-0000-4000-8000-000000000003',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Temporary shelter materials',
        '[Synthetic demo] Supply tarpaulins, ropes, and sleeping mats for households whose homes flooded.',
        'Mudichur, Tambaram', 64, 'high', 92000.00, 'pending'
    ),
    (
        '61000000-0000-4000-8000-000000000004',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Essential medicines and first aid',
        '[Synthetic demo] Restock basic medicines, wound care, and first-aid supplies at an evacuation point.',
        'Velachery, Chennai', 42, 'critical', 27500.00, 'pending'
    ),
    (
        '61000000-0000-4000-8000-000000000005',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Support for elderly residents',
        '[Synthetic demo] Arrange escorted transport and essential supplies for elderly and mobility-impaired residents.',
        'Urapakkam, Chengalpattu', 23, 'high', 31800.00, 'approved'
    ),
    (
        '61000000-0000-4000-8000-000000000006',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Emergency sanitation supplies',
        '[Synthetic demo] Provide hygiene kits, disinfectant, and temporary sanitation supplies after floodwater recedes.',
        'Manali, Chennai', 135, 'medium', 44750.00, 'pending'
    ),
    (
        '61000000-0000-4000-8000-000000000007',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Emergency access-road inspection',
        '[Synthetic demo] Inspect and clear a flooded access road so relief vehicles can reach affected streets.',
        'Thirumudivakkam, Chennai', 310, 'high', 78500.00, 'fulfilled'
    ),
    (
        '61000000-0000-4000-8000-000000000008',
        'cb7aac04-4ef6-40f0-8eed-6d25d739fb8e',
        '[Synthetic demo] Clear fallen branches on distribution route',
        '[Synthetic demo] Remove fallen branches and vegetation hazards blocking a route used for relief distribution.',
        'Madipakkam, Chennai', 78, 'medium', 19600.00, 'rejected'
    )
ON CONFLICT (id) DO NOTHING;